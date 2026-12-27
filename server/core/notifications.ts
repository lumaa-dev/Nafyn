// notification dispatcher: turns "something happened" into "who hears about it, over which channel".
//
// Delivery lives in the two channel modules - server/utils/webhook.ts and server/utils/apn.ts - and this file
// only decides recipients and wording:
//   * request events go to the requester and every MANAGE_REQUESTS holder (ADMIN included), minus whoever
//     caused the event (a manager doesn't need a push about the request they just accepted), over APNs alerts
//     and their personal webhooks - and to every global (instance) webhook. Exception: the APNs push for
//     request.completed goes to the requester alone (request.failed still reaches managers too);
//   * a release going out goes to its subscriber only, over APNs and their personal webhooks. Never global.
//   * whoever gets a push also gets the notification in their inbox (core/inbox.ts, the notifications screen) -
//     written first, so the push carries that row's id and the person's unread count (the app icon badge).
//     That holds even when no push service is configured: the inbox is Nafyn's own.
//
// Every entry point is fire-and-forget: a slow Discord or an APNs outage must never hold up, or fail, the
// request/download/scheduler code path that triggered it. Errors are logged here and go nowhere else.
import type { NafynRequest } from "../entity/NafynRequest";
import type { NotificationEvent, NotificationMessage } from "../entity/Notification";
import { Permission } from "../entity/Permission";
import { getRequestById } from "./requests";
import { getUserDisplayName, listUserIdsWithPermission } from "./users";
import type { DueSubscription } from "./releaseSubscriptions";
import { sendGlobalWebhook, sendWebhookToUsers } from "../utils/webhook";
import { addToInboxes, unreadCounts, type InboxInput } from "./inbox";
import { listFeaturedRecipients } from "./featured";
import {
    announceRequestActivityEnd,
    endReleaseActivity,
    endRequestActivity,
    sendBadgeToUsers,
    sendNotificationToSession,
    sendNotificationToUsers,
    type PerUserAlert,
    startReleaseActivity,
    startRequestActivity,
    updateRequestActivity,
    type ApnAlert
} from "../utils/apn";
import { onAnyDownloadProgress } from "../utils/downloadEvents";
import { publicUrl } from "../utils/publicUrl";

function fireAndForget(label: string, work: () => Promise<unknown>): void {
    work().catch((err) => console.error(`[notifications] ${label} failed:`, err));
}

function requesterId(request: NafynRequest): string | null {
    if (!request.requestedBy) return null;
    return typeof request.requestedBy === "string" ? request.requestedBy : request.requestedBy.id;
}

/**
 * Writes the notification into each recipient's inbox and returns what each one's push adds (badge, row id).
 * Never throws: a database hiccup here must not cost anyone the push itself.
 */
async function recordInInboxes(userIds: string[], input: InboxInput): Promise<Map<string, PerUserAlert> | undefined> {
    if (userIds.length === 0) return undefined;
    try {
        const ids = await addToInboxes(userIds, input);
        const counts = await unreadCounts([...ids.keys()]);
        return new Map([...ids].map(([userId, notificationId]) => [userId, { badge: counts.get(userId) ?? 0, notificationId }]));
    } catch (error) {
        console.error("[notifications] could not write to the inbox:", error);
        return undefined;
    }
}

/**
 * Someone who can't log in asked to change this account's password: a push to the one device that gets the prompt
 * (utils/passwordRequests.ts). Not in the inbox, which every device shows and which keeps things for months: ten
 * minutes later there is nothing left to answer. Fire-and-forget.
 */
export function notifyPasswordRequest(userId: string, sessionId: string, device: string): void {
    fireAndForget("password request", () => sendNotificationToSession(userId, sessionId, {
        title: "Change your password?",
        body: `Asked from ${device}. Open Nafyn to choose a new one, or ignore this if it wasn't you.`,
        titleLocKey: "NAFYN_PASSWORD_REQUEST_TITLE",
        locKey: "NAFYN_PASSWORD_REQUEST_BODY",
        locArgs: [device],
        threadId: "password",
        category: "NAFYN_PASSWORD",
        data: { event: "password" }
    }));
}

/** Read / unread changed (on some device): every device of the person gets the new badge. Fire-and-forget. */
export function notifyUnreadChanged(userId: string): void {
    fireAndForget("badge", async () => {
        await sendBadgeToUsers(await unreadCounts([userId]));
    });
}

/**
 * A hand-written notification (CREATE_NOTIFICATIONS): title and body exactly as written, no image, no link,
 * pushed to every device of each recipient (a device's event filter does not apply - it is not an event). The
 * inbox write is awaited (the route reports it), the push is not. Returns how many inboxes it reached.
 */
export async function sendCustomNotification(senderId: string, recipientIds: string[], title: string, body: string): Promise<number> {
    const ids = await addToInboxes(recipientIds, { kind: "custom", title, body, senderId });
    fireAndForget("custom notification", async () => {
        const counts = await unreadCounts([...ids.keys()]);
        const perUser = new Map([...ids].map(([userId, notificationId]) => [userId, { badge: counts.get(userId) ?? 0, notificationId }]));
        await sendNotificationToUsers([...ids.keys()], "custom", {
            title,
            body,
            threadId: "custom",
            category: "NAFYN_CUSTOM",
            data: { event: "custom" }
        }, undefined, perUser);
    });
    return ids.size;
}

/**
 * Someone featured a track on Discover (core/featured.ts). Who hears about it:
 *   * inbox + push: every account except its creator and whoever turned "Featured tracks" off (Settings ->
 *     Notifications, per account). Opening it leads to Discover (kind `featured`, no link). A device's event
 *     filter does not apply - the account-wide switch is the one that decides;
 *   * webhooks (`featured.created`): the personal webhooks of those same accounts (so the switch silences them
 *     too), and every global webhook - the instance's activity feed - whoever created it.
 * Fire-and-forget.
 *
 * The push title is the creator's own text, sent as written (no loc key: it is in no language of ours). The body
 * is localized: NAFYN_FEATURED_BODY, args [track title, artist, suggester].
 */
export function notifyFeaturedTrack(input: { featuredId: string, creatorId: string, title: string, trackTitle: string, artist: string, musicbrainzId: string | null, coverArt: string | null }): void {
    fireAndForget("featured", async () => {
        const recipients = await listFeaturedRecipients(input.creatorId);
        const suggester = await getUserDisplayName(input.creatorId) ?? "Someone";
        const body = `${input.trackTitle} by ${input.artist}`;
        const args = [input.trackTitle, input.artist, suggester];

        const message: NotificationMessage = {
            event: "featured.created",
            title: input.title,
            body,
            footer: `Suggested by ${suggester}`,
            url: publicUrl("/discover"),
            imageUrl: input.coverArt,
            data: {
                featuredId: input.featuredId,
                title: input.title,
                track: input.trackTitle,
                artist: input.artist,
                musicbrainzId: input.musicbrainzId,
                suggestedBy: suggester
            }
        };

        const perUser = recipients.length === 0 ? undefined : await recordInInboxes(recipients, {
            kind: "featured",
            title: input.title,
            body: `${body} · Suggested by ${suggester}`,
            titleKey: null,
            bodyKey: "NAFYN_FEATURED_BODY",
            args,
            imageUrl: input.coverArt,
            // no `link`: clients open Discover for kind `featured` (a new link type would break older apps' decoding)
            link: null
        });

        await Promise.allSettled([
            recipients.length === 0 ? Promise.resolve() : sendNotificationToUsers(recipients, "featured", {
                title: input.title,
                body: `${body} · Suggested by ${suggester}`,
                locKey: "NAFYN_FEATURED_BODY",
                locArgs: args,
                threadId: "featured",
                category: "NAFYN_FEATURED",
                imageUrl: input.coverArt,
                data: { event: "featured", featuredId: input.featuredId }
            }, undefined, perUser),
            sendWebhookToUsers(recipients, message),
            sendGlobalWebhook(message)
        ]);
    });
}

function mediaPath(type: "album" | "track", musicbrainzId: string): string {
    return type === "album" ? `/a/${musicbrainzId}` : `/t/${musicbrainzId}`;
}

interface RequestContext {
    requestId: string,
    musicbrainzId: string,
    type: "album" | "track",
    title: string,
    artist: string,
    coverArt: string | null,
    requesterId: string | null,
    requesterName: string
}

async function requestContext(request: NafynRequest): Promise<RequestContext> {
    const id = requesterId(request);
    const name = typeof request.requestedBy === "object" && request.requestedBy
        ? (request.requestedBy.displayName || request.requestedBy.username)
        : id ? await getUserDisplayName(id) : null;
    const artist = request.info ? (typeof request.info.artist === "string" ? request.info.artist : request.info.artist.name) : null;
    return {
        requestId: request.id,
        musicbrainzId: request.musicbrainzId,
        type: request.type,
        title: request.info?.title ?? "Unknown title",
        artist: artist ?? "Unknown artist",
        coverArt: request.info?.coverArt ?? null,
        requesterId: id,
        requesterName: name ?? "a deleted user"
    };
}

const REQUEST_COPY: Record<Extract<NotificationEvent, `request.${string}`>, { title: string, body: (c: RequestContext) => string, key: string }> = {
    "request.created": { title: "New request", body: (c) => `${c.requesterName} requested ${c.title} by ${c.artist}`, key: "REQUEST_CREATED" },
    "request.accepted": { title: "Request accepted", body: (c) => `${c.title} by ${c.artist} was accepted and is being downloaded`, key: "REQUEST_ACCEPTED" },
    "request.denied": { title: "Request denied", body: (c) => `${c.title} by ${c.artist} was denied`, key: "REQUEST_DENIED" },
    "request.completed": { title: "Download complete", body: (c) => `${c.title} by ${c.artist} is ready to play`, key: "REQUEST_COMPLETED" },
    "request.failed": { title: "Download failed", body: (c) => `${c.title} by ${c.artist} could not be downloaded`, key: "REQUEST_FAILED" }
};

async function dispatchRequestEvent(event: keyof typeof REQUEST_COPY, ctx: RequestContext, options: { actorId?: string | null, includeRequester: boolean, detail?: string | null, skipPush?: boolean, requesterOnlyPush?: boolean, excludePushSessionIds?: ReadonlySet<string> }): Promise<void> {
    const copy = REQUEST_COPY[event];
    const body = options.detail ? `${copy.body(ctx)} (${options.detail})` : copy.body(ctx);

    const managers = await listUserIdsWithPermission(Permission.MANAGE_REQUESTS);
    const recipients = new Set(managers);
    if (options.includeRequester && ctx.requesterId) recipients.add(ctx.requesterId);
    else if (ctx.requesterId) recipients.delete(ctx.requesterId);
    if (options.actorId) recipients.delete(options.actorId);
    const userIds = [...recipients];
    // APNs only: "Download complete" is for whoever asked, managers keep hearing about it over webhooks
    const pushUserIds = options.requesterOnlyPush ? (ctx.requesterId ? [ctx.requesterId] : []) : userIds;

    const message: NotificationMessage = {
        event,
        title: copy.title,
        body,
        footer: `Requested by ${ctx.requesterName} · ${ctx.type === "album" ? "Album" : "Track"}`,
        url: publicUrl(mediaPath(ctx.type, ctx.musicbrainzId)),
        imageUrl: ctx.coverArt,
        data: {
            requestId: ctx.requestId,
            musicbrainzId: ctx.musicbrainzId,
            type: ctx.type,
            title: ctx.title,
            artist: ctx.artist,
            requestedBy: ctx.requesterName,
            detail: options.detail ?? null
        }
    };

    // APNs: Localizable.strings keys NAFYN_<KEY>_TITLE / NAFYN_<KEY>_BODY with args [requester, title, artist]
    const alert: ApnAlert = {
        title: copy.title,
        body,
        titleLocKey: `NAFYN_${copy.key}_TITLE`,
        locKey: `NAFYN_${copy.key}_BODY`,
        locArgs: [ctx.requesterName, ctx.title, ctx.artist],
        threadId: `request-${ctx.requestId}`,
        category: "NAFYN_REQUEST",
        imageUrl: ctx.coverArt,
        data: { event, requestId: ctx.requestId, musicbrainzId: ctx.musicbrainzId, type: ctx.type }
    };

    // the inbox follows the push: whoever is (or would be, with push on) alerted keeps it in their notifications.
    // A new request leads managers to the requests list; anything else to the album/track it is about.
    const perUser = options.skipPush ? undefined : await recordInInboxes(pushUserIds, {
        kind: event,
        title: copy.title,
        body,
        titleKey: alert.titleLocKey,
        bodyKey: alert.locKey,
        args: alert.locArgs,
        imageUrl: ctx.coverArt,
        link: event === "request.created" ? { type: "requests" } : { type: ctx.type, id: ctx.musicbrainzId }
    });

    await Promise.allSettled([
        options.skipPush ? Promise.resolve() : sendNotificationToUsers(pushUserIds, event, alert, options.excludePushSessionIds, perUser),
        sendWebhookToUsers(userIds, message),
        sendGlobalWebhook(message)
    ]);
}

function liveActivityAttributes(ctx: RequestContext) {
    return { requestId: ctx.requestId, type: ctx.type, title: ctx.title, artistName: ctx.artist, coverArt: ctx.coverArt };
}

/**
 * A request was just created.
 *
 * "New request" exists to tell the people who manage requests there is something for them to decide. An
 * auto-accepted request has nothing to decide - it is already downloading - so it sends managers no push.
 * Webhooks still carry it (flagged "auto-accepted"): they double as an activity feed for the instance.
 */
export function notifyRequestCreated(request: NafynRequest, autoAccepted: boolean): void {
    fireAndForget("request.created", async () => {
        const ctx = await requestContext(request);
        await Promise.allSettled([
            dispatchRequestEvent("request.created", ctx, { includeRequester: false, detail: autoAccepted ? "auto-accepted" : null, skipPush: autoAccepted })
        ]);
    });
}

/** A manager accepted a waiting request. The Live Activity does not start here - see notifyRequestStarted. */
export function notifyRequestAccepted(request: NafynRequest, actorId: string): void {
    fireAndForget("request.accepted", async () => {
        const ctx = await requestContext(request);
        await dispatchRequestEvent("request.accepted", ctx, { actorId, includeRequester: true });
    });
}

/**
 * The pipeline took a request off the download queue and begins resolving it on MusicBrainz / searching
 * Soulseek: this, not acceptance, starts the requester's Live Activity. A request that is accepted but still
 * waiting for a free download slot has nothing to show yet.
 */
export function notifyRequestStarted(request: NafynRequest): void {
    fireAndForget("request activity start", async () => {
        const ctx = await requestContext(request);
        if (ctx.requesterId) await startRequestActivity(ctx.requesterId, liveActivityAttributes(ctx));
    });
}

export function notifyRequestDenied(request: NafynRequest, actorId: string): void {
    fireAndForget("request.denied", async () => {
        const ctx = await requestContext(request);
        await dispatchRequestEvent("request.denied", ctx, { actorId, includeRequester: true });
    });
}

/** The download pipeline is done with a request, one way or the other. */
export function notifyRequestFinished(requestId: string, outcome: "completed" | "failed", detail: string | null = null): void {
    // synchronous on purpose: the next request the pipeline starts must already see this activity as finishing
    announceRequestActivityEnd(requestId);
    fireAndForget(`request.${outcome}`, async () => {
        const request = await getRequestById(requestId);
        const ctx = request ? await requestContext(request) : null;
        const event = outcome === "completed" ? "request.completed" : "request.failed";

        // the Live Activity shows the outcome in the Dynamic Island for a few seconds, then ends
        const copy = REQUEST_COPY[event];
        const activitySessions = await endRequestActivity(requestId, outcome, detail, ctx ? { title: ctx.title, body: copy.title } : undefined);
        if (!ctx) return;

        // a success is already told by the Live Activity on the devices running it, so only the others (Live
        // Activities switched off, or not supported) get the plain alert. A failure is always pushed.
        await dispatchRequestEvent(event, ctx, {
            includeRequester: true,
            detail,
            requesterOnlyPush: outcome === "completed",
            excludePushSessionIds: outcome === "completed" ? activitySessions : undefined
        });
    });
}

/**
 * A request was cancelled (POST /api/v1/request/{id}/cancel). Whoever cancelled it asked for it, so nobody is
 * alerted: a running Live Activity just shows "Cancelled" briefly and ends.
 */
export function notifyRequestCancelled(requestId: string): void {
    announceRequestActivityEnd(requestId);
    fireAndForget("request.cancelled", async () => {
        await endRequestActivity(requestId, "failed", "Cancelled");
    });
}

/** The scheduler hit releaseAt - 3 h for a subscription. */
export function notifyReleaseSoon(sub: DueSubscription): void {
    fireAndForget("release countdown", async () => {
        await startReleaseActivity(sub.userId, {
            subscriptionId: sub.id,
            musicbrainzId: sub.musicbrainzId,
            type: sub.type,
            title: sub.title ?? "Unknown title",
            artistName: sub.artistName ?? "Unknown artist",
            coverArt: sub.coverArt
        }, sub.releaseAt);
    });
}

/** The scheduler hit releaseAt for a subscription: it's out, tell the subscriber (and only them). */
export function notifyReleaseOut(sub: DueSubscription): void {
    fireAndForget("release.out", async () => {
        const title = sub.title ?? "Unknown title";
        const artist = sub.artistName ?? "Unknown artist";
        const body = `${title} by ${artist} is out now`;

        const message: NotificationMessage = {
            event: "release.out",
            title: "Out now",
            body,
            footer: sub.type === "album" ? "Album" : "Track",
            url: publicUrl(mediaPath(sub.type, sub.musicbrainzId)),
            imageUrl: sub.coverArt,
            data: { subscriptionId: sub.id, musicbrainzId: sub.musicbrainzId, type: sub.type, title, artist, releaseDate: sub.releaseDate }
        };

        const perUser = await recordInInboxes([sub.userId], {
            kind: "release.out",
            title: "Out now",
            body,
            titleKey: "NAFYN_RELEASE_OUT_TITLE",
            bodyKey: "NAFYN_RELEASE_OUT_BODY",
            args: [title, artist],
            imageUrl: sub.coverArt,
            link: { type: sub.type, id: sub.musicbrainzId }
        });

        await Promise.allSettled([
            endReleaseActivity(sub.id, sub.releaseAt),
            sendNotificationToUsers([sub.userId], "release.out", {
                title: "Out now",
                body,
                titleLocKey: "NAFYN_RELEASE_OUT_TITLE",
                locKey: "NAFYN_RELEASE_OUT_BODY",
                locArgs: [title, artist],
                threadId: `release-${sub.musicbrainzId}`,
                category: "NAFYN_RELEASE",
                imageUrl: sub.coverArt,
                data: { event: "release.out", musicbrainzId: sub.musicbrainzId, type: sub.type }
            }, undefined, perUser),
            sendWebhookToUsers([sub.userId], message)
        ]);
    });
}

let listening = false;

/** Wires download progress into request Live Activities. Idempotent; called from the notifications plugin. */
export function startNotificationListeners(): void {
    if (listening) return;
    listening = true;
    onAnyDownloadProgress((event) => {
        fireAndForget("request activity update", () => updateRequestActivity(event));
    });
}
