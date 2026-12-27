// Push notifications for the Nafyn apps: token storage, alerts, Live Activities / Live Updates and Now Playing
// remote sessions, dispatched to Apple (APNs, the iOS app) and to Firebase Cloud Messaging (FCM, the Android
// app - transport in fcm.ts, payloads in fcmPayload.ts). Every token row says which one it belongs to
// (`platform`), and send() routes each target to its service.
//
// Everything here is a silent no-op until a service is configured (APNs: APN_KEY_ID + APN_TEAM_ID + a .p8 key;
// FCM: FCM_SERVICE_ACCOUNT_FILE) - the same "not configured means skipped, never an error" contract as the
// optional metadata providers. Nothing in this file can be exercised without a device, so the payload shapes
// below are the contract with the Nafyn apps and are documented in CLAUDE.md ("Notifications"); change them on
// both sides at once.
//
// Android has no push-to-start or per-activity tokens: the app registers its one FCM token under each kind it
// opts into (alert, la-start:request, la-start:release, nowplaying-start), and when a start goes to an Android
// device the server records that same token in apn_activity_tokens itself (recordAndroidActivities), so the
// updates and the end of that activity reach it exactly like an iOS update token.
//
// Token kinds (apn_devices.kind) - push-to-start tokens are minted per ActivityKit attributes type, so each
// startable thing needs its own:
//   alert             regular device token (UIApplication.registerForRemoteNotifications)
//   la-start:request  Activity<NafynRequestActivityAttributes>.pushToStartTokenUpdates
//   la-start:release  Activity<NafynReleaseCountdownAttributes>.pushToStartTokenUpdates
//   nowplaying-start  RemoteMediaSession<…>.pushToStartTokenUpdates (iOS 27)
// Once started, each activity/session hands the app a token addressing only it; the app sends that back with
// POST /api/v1/user/activities and it lands in apn_activity_tokens (kind request|release|nowplaying, refId).
//
// Tokens are bound to the login that registered them (sessionId = JWT jti): logging out or revoking that
// session drops them (deleteApnDataForSession), so a phone that was signed out stops receiving pushes.
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
    Notification,
    Provider,
    type NotificationPushType,
    type ResponseFailure
} from "@parse/node-apn";
import { getUsersDb } from "../core/db";
import { fcmEnabled, sendFcm } from "./fcm";
import {
    fcmActivityMessage,
    fcmAlertMessage,
    fcmBadgeMessage,
    fcmNowPlayingMessage,
    normalizePushToken,
    type FcmActivityKind,
    type FcmMessage,
    type PushAlert,
    type PushPlatform
} from "./fcmPayload";
import { getUnitySettings } from "../core/unitySettings";
import { isNotificationEvent, type NotificationEvent } from "../entity/Notification";
import type { DownloadProgressEvent } from "./downloadEvents";
import { toArchiveCoverUrl } from "./coverUrl";

const DEFAULT_APP_BUNDLE = "fr.lumaa.Nafyn";

export type ApnEnvironment = "sandbox" | "production";
export const APN_DEVICE_KINDS = ["alert", "la-start:request", "la-start:release", "nowplaying-start"] as const;
export type ApnDeviceKind = typeof APN_DEVICE_KINDS[number];
export const APN_ACTIVITY_KINDS = ["request", "release", "nowplaying"] as const;
export type ApnActivityKind = typeof APN_ACTIVITY_KINDS[number];

// ActivityKit attributes type names - must match the Swift struct names in the app, since a push-to-start
// payload names the type it starts by string
export const REQUEST_ACTIVITY_TYPE = "NafynRequestActivityAttributes";
export const RELEASE_ACTIVITY_TYPE = "NafynReleaseCountdownAttributes";

// how long a finished request's outcome stays up in the Dynamic Island before the Live Activity is ended and
// removed from the lock screen too (ending an activity hides its Dynamic Island presentation at once, so the
// outcome goes out as an update first and the end follows after this)
const REQUEST_ACTIVITY_OUTCOME_MS = 5_000;
// a request Live Activity that was not updated for this long is stale: the sweep ends it and removes it from
// the lock screen. That says nothing about the request, which may still be running (a stalled peer).
export const REQUEST_ACTIVITY_STALE_MS = 15 * 60 * 1000;
// how long the "out now" countdown stays up after release. iOS ends any Live Activity 8 hours after it
// started; the countdown starts 3 hours before release, so this always fits inside that window.
const RELEASE_ACTIVITY_LINGER_MS = 60 * 60 * 1000;
// Apple budgets Live Activity updates; a progress-only update (apns-priority 5) waits at least this long
const REQUEST_UPDATE_MIN_INTERVAL_MS = 15_000;
// every request Live Activity push of one user goes through one pacer (see enqueueActivityJob): the budget
// Apple enforces is per app on the device, not per activity, so ten running requests share it
const ACTIVITY_PUSH_MIN_GAP_MS = 2_000;
// apns-priority 10 is budgeted by iOS; once spent, *all* the app's Live Activities stop updating for minutes.
// A user gets at most one priority 10 update per this long, the rest go out at priority 5.
const ACTIVITY_HIGH_PRIORITY_MIN_GAP_MS = 20_000;
// a push that APNs never answers must not stall the user's queue
const ACTIVITY_PUSH_TIMEOUT_MS = 20_000;
// APNs said "too many requests" / "unavailable": pause (doubling) between these
const ACTIVITY_BACKOFF_MIN_MS = 30_000;
const ACTIVITY_BACKOFF_MAX_MS = 5 * 60_000;

// `nowplaying` isn't in node-apn's NotificationPushType union yet; the library copies `pushType` straight into
// the apns-push-type header (lib/notification/index.js), so widening the type locally is all it takes
type ApnPushType = NotificationPushType | "nowplaying";

// APNs reasons meaning "this token will never work again" - the row is deleted
const DEAD_TOKEN_REASONS = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken"]);

// ---------------------------------------------------------------------------------------------------------
// configuration
// ---------------------------------------------------------------------------------------------------------

function env(name: string, legacy: string): string {
    return (process.env[name] ?? process.env[legacy] ?? "").trim();
}

function bundleId(): string {
    return env("APN_BUNDLE_ID", "APP_BUNDLE") || DEFAULT_APP_BUNDLE;
}

let keyPathCache: string | null | undefined;

function findP8file(): string | undefined {
    try {
        const keyDirectory = env("APN_KEY_DIR", "KEY_DIR") || ".";
        const projectRoot = resolve(process.cwd(), keyDirectory);
        const files = readdirSync(projectRoot);
        const p8files = files.filter((file) => file.endsWith(".p8"));

        if (p8files.length <= 0) {
            return;
        }

        // prefer the key whose name matches the configured key id (AuthKey_<KEYID>.p8)
        const keyId = env("APN_KEY_ID", "KEY_ID");
        const exact = p8files.find((file) => keyId && file === `AuthKey_${keyId}.p8`);
        if (exact) return resolve(projectRoot, exact);

        if (p8files.length > 1) {
            console.warn(`[apn] multiple .p8 files found: ${p8files.join(", ")}. Using the first one.`);
        }

        return resolve(projectRoot, p8files[0]!);
    } catch (err) {
        console.error("[apn] could not look for a .p8 key:", err);
        return;
    }
}

function keyPath(): string | null {
    if (keyPathCache === undefined) keyPathCache = findP8file() ?? null;
    return keyPathCache;
}

/** true once a key id, team id and .p8 key are all present */
export function apnEnabled(): boolean {
    return !!env("APN_KEY_ID", "KEY_ID") && !!env("APN_TEAM_ID", "TEAM_ID") && keyPath() !== null;
}

/** true when at least one push service (APNs or FCM) can send */
export function pushEnabled(): boolean {
    return apnEnabled() || fcmEnabled();
}

/** the effective APNs settings, as read from the environment - for diagnostics (envCheck.ts, scripts/apn-test.ts) */
export function apnSettings() {
    return {
        keyId: env("APN_KEY_ID", "KEY_ID"),
        teamId: env("APN_TEAM_ID", "TEAM_ID"),
        bundleId: bundleId(),
        keyDir: env("APN_KEY_DIR", "KEY_DIR") || ".",
        keyPath: keyPath(),
        legacyNames: ["KEY_ID", "TEAM_ID", "APP_BUNDLE", "KEY_DIR"].filter((name) => process.env[name] !== undefined)
    };
}

// one provider per APNs environment: a token minted by a development (Xcode) build is only valid against the
// sandbox gateway, a TestFlight/App Store one only against production - each token row says which it is
const providers = new Map<ApnEnvironment, Provider>();

function getProvider(environment: ApnEnvironment): Provider {
    let provider = providers.get(environment);
    if (!provider) {
        provider = new Provider({
            production: environment === "production",
            token: {
                key: keyPath()!,
                keyId: env("APN_KEY_ID", "KEY_ID"),
                teamId: env("APN_TEAM_ID", "TEAM_ID")
            }
        });
        providers.set(environment, provider);
    }
    return provider;
}

function defaultEnvironment(): ApnEnvironment {
    return process.env.APN_PRODUCTION === "true" ? "production" : "sandbox";
}

// ---------------------------------------------------------------------------------------------------------
// token storage
// ---------------------------------------------------------------------------------------------------------

interface DeviceRow {
    id: string,
    userId: string,
    sessionId: string,
    platform: PushPlatform,
    token: string,
    kind: ApnDeviceKind,
    environment: ApnEnvironment,
    deviceName: string | null,
    events: string | null,
    createdAt: number,
    lastSeenAt: number
}

/**
 * One physical device, as the settings screen shows it. The apps register up to four tokens per device (alert,
 * request Live Activities, release countdowns, Now Playing) - an implementation detail nobody should have to
 * manage separately - so they are folded into one entry per login (`sessionId`), the thing that is actually
 * 1:1 with an install. Removing the device removes every token behind it.
 */
export interface ApnDeviceSummary {
    /** the login's session id; what DELETE /api/v1/user/devices/{id} takes */
    id: string,
    /** ios (APNs) or android (FCM) */
    platform: PushPlatform,
    deviceName: string | null,
    environment: ApnEnvironment,
    /** which push features this device registered for */
    kinds: ApnDeviceKind[],
    events: NotificationEvent[] | null,
    /** true when it was registered by the session making the request */
    currentSession: boolean,
    createdAt: number,
    lastSeenAt: number
}

interface ApnTarget {
    token: string,
    environment: ApnEnvironment,
    platform: PushPlatform
}

// APNs device and push-to-start tokens are hex strings (32 bytes today, Apple reserves the right to grow them)
const TOKEN_RE = /^[0-9a-fA-F]{64,400}$/;

export function isValidApnToken(token: unknown): token is string {
    return typeof token === "string" && TOKEN_RE.test(token);
}

function parseEvents(raw: string | null): NotificationEvent[] | null {
    if (raw == null) return null;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function groupDevices(rows: DeviceRow[], currentSessionId?: string): ApnDeviceSummary[] {
    const bySession = new Map<string, DeviceRow[]>();
    for (const row of rows) {
        const group = bySession.get(row.sessionId) ?? [];
        group.push(row);
        bySession.set(row.sessionId, group);
    }

    return [...bySession.entries()].map(([sessionId, group]) => {
        // the alert token carries the user's event filter and is the one every device has; the rest follow it
        const primary = group.find((r) => r.kind === "alert") ?? group[0]!;
        const newestFirst = [...group].sort((a, b) => Number(b.lastSeenAt) - Number(a.lastSeenAt));
        return {
            id: sessionId,
            platform: primary.platform ?? "ios",
            deviceName: newestFirst.find((r) => r.deviceName)?.deviceName ?? null,
            environment: primary.environment,
            kinds: [...new Set(group.map((r) => r.kind))],
            events: parseEvents(primary.events),
            currentSession: sessionId === currentSessionId,
            createdAt: Math.min(...group.map((r) => Number(r.createdAt))),
            lastSeenAt: Math.max(...group.map((r) => Number(r.lastSeenAt)))
        };
    }).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

export interface RegisterDeviceInput {
    platform: PushPlatform,
    token: string,
    kind: ApnDeviceKind,
    environment: ApnEnvironment,
    deviceName: string | null,
    events: NotificationEvent[] | null
}

/**
 * Stores (or refreshes) a token for the calling login. Upserts on (token, kind): a token that shows up under a
 * different account (the device was signed into someone else) moves to that account instead of being shared.
 */
export async function registerDevice(userId: string, sessionId: string, input: RegisterDeviceInput): Promise<ApnDeviceSummary> {
    const now = Date.now();
    const db = getUsersDb();
    await db.prepare(`
        INSERT INTO apn_devices (id, userId, sessionId, platform, token, kind, environment, deviceName, events, createdAt, lastSeenAt)
        VALUES (:id, :userId, :sessionId, :platform, :token, :kind, :environment, :deviceName, :events, :now, :now)
        ON DUPLICATE KEY UPDATE userId = VALUES(userId), sessionId = VALUES(sessionId), platform = VALUES(platform),
            environment = VALUES(environment), deviceName = VALUES(deviceName), events = VALUES(events), lastSeenAt = VALUES(lastSeenAt)
    `).run({
        id: randomUUID(),
        userId,
        sessionId,
        platform: input.platform,
        token: normalizePushToken(input.platform, input.token),
        kind: input.kind,
        environment: input.environment,
        deviceName: input.deviceName,
        events: input.events ? JSON.stringify(input.events) : null,
        now
    });

    const rows = await db.prepare(`SELECT * FROM apn_devices WHERE userId = ? AND sessionId = ?`).all(userId, sessionId) as DeviceRow[];
    return groupDevices(rows, sessionId)[0]!;
}

export async function listDevices(userId: string, currentSessionId?: string): Promise<ApnDeviceSummary[]> {
    const rows = await getUsersDb().prepare(`SELECT * FROM apn_devices WHERE userId = ? ORDER BY lastSeenAt DESC`).all(userId) as DeviceRow[];
    return groupDevices(rows, currentSessionId);
}

/** how many raw tokens the user has registered - what the per-user cap counts, not the device count */
export async function countDeviceTokens(userId: string): Promise<number> {
    const row = await getUsersDb().prepare(`SELECT COUNT(*) AS count FROM apn_devices WHERE userId = ?`).get(userId) as { count: number };
    return Number(row.count);
}

/** Removes a device (every token it registered, including running Live Activities and Now Playing). `id` is the device's session id. */
export async function deleteDevice(userId: string, id: string): Promise<boolean> {
    const db = getUsersDb();
    const tokens = await db.prepare(`DELETE FROM apn_devices WHERE userId = ? AND sessionId = ?`).run(userId, id);
    const activities = await db.prepare(`DELETE FROM apn_activity_tokens WHERE userId = ? AND sessionId = ?`).run(userId, id);
    return tokens.changes + activities.changes > 0;
}

/** Registers the (iOS) update token of a running Live Activity / Now Playing session. Ownership of `refId` is the caller's job. */
export async function registerActivityToken(userId: string, sessionId: string, input: { kind: ApnActivityKind, refId: string, token: string, environment: ApnEnvironment }): Promise<void> {
    await getUsersDb().prepare(`
        INSERT INTO apn_activity_tokens (id, userId, sessionId, kind, refId, token, environment, createdAt, updatedAt)
        VALUES (:id, :userId, :sessionId, :kind, :refId, :token, :environment, :createdAt, :createdAt)
        ON DUPLICATE KEY UPDATE token = VALUES(token), environment = VALUES(environment), createdAt = VALUES(createdAt), updatedAt = VALUES(updatedAt)
    `).run({
        id: randomUUID(),
        userId,
        sessionId,
        kind: input.kind,
        refId: input.refId,
        token: input.token.toLowerCase(),
        environment: input.environment,
        createdAt: Date.now()
    });
}

async function activityTargets(kind: ApnActivityKind, refId: string): Promise<ApnTarget[]> {
    return await getUsersDb().prepare(
        `SELECT token, environment, platform FROM apn_activity_tokens WHERE kind = ? AND refId = ?`
    ).all(kind, refId) as ApnTarget[];
}

async function activityTargetsWithUser(kind: ApnActivityKind, refId: string): Promise<(ApnTarget & { userId: string })[]> {
    return await getUsersDb().prepare(
        `SELECT token, environment, platform, userId FROM apn_activity_tokens WHERE kind = ? AND refId = ?`
    ).all(kind, refId) as (ApnTarget & { userId: string })[];
}

/**
 * An activity was just started on these devices. iOS devices answer with their own update token
 * (POST /api/v1/user/activities); Android ones never do, so their FCM token is recorded as the activity's
 * token right here, and update/end/the stale sweep then reach them like any other.
 */
async function recordAndroidActivities(userId: string, targets: (ApnTarget & { sessionId: string })[], kind: ApnActivityKind, refId: string): Promise<void> {
    const now = Date.now();
    for (const target of targets) {
        if (target.platform !== "android") continue;
        await getUsersDb().prepare(`
            INSERT INTO apn_activity_tokens (id, userId, sessionId, platform, kind, refId, token, environment, createdAt, updatedAt)
            VALUES (:id, :userId, :sessionId, 'android', :kind, :refId, :token, 'production', :now, :now)
            ON DUPLICATE KEY UPDATE token = VALUES(token), platform = VALUES(platform), createdAt = VALUES(createdAt), updatedAt = VALUES(updatedAt)
        `).run({ id: randomUUID(), userId, sessionId: target.sessionId, kind, refId, token: target.token, now });
    }
}

/** Logins that currently run a Live Activity for this refId, i.e. devices where one is really on screen. */
async function activitySessionIds(kind: ApnActivityKind, refId: string): Promise<Set<string>> {
    const rows = await getUsersDb().prepare(
        `SELECT DISTINCT sessionId FROM apn_activity_tokens WHERE kind = ? AND refId = ?`
    ).all(kind, refId) as { sessionId: string }[];
    return new Set(rows.map((row) => row.sessionId));
}

async function deleteActivityTokens(kind: ApnActivityKind, refId: string): Promise<void> {
    await getUsersDb().prepare(`DELETE FROM apn_activity_tokens WHERE kind = ? AND refId = ?`).run(kind, refId);
}

/** logout / session revoke: the device behind that login stops receiving anything */
export async function deleteApnDataForSession(sessionId: string): Promise<void> {
    const db = getUsersDb();
    await db.prepare(`DELETE FROM apn_devices WHERE sessionId = ?`).run(sessionId);
    await db.prepare(`DELETE FROM apn_activity_tokens WHERE sessionId = ?`).run(sessionId);
}

// erasure helper (GDPR art. 17)
export async function deleteApnDataForUser(userId: string): Promise<number> {
    const db = getUsersDb();
    const devices = await db.prepare(`DELETE FROM apn_devices WHERE userId = ?`).run(userId);
    await db.prepare(`DELETE FROM apn_activity_tokens WHERE userId = ?`).run(userId);
    return devices.changes;
}

// data-access export (GDPR art. 15): metadata only, tokens are credentials for pushing to that device
export async function listDeviceExportForUser(userId: string): Promise<{ platform: PushPlatform, kind: ApnDeviceKind, environment: ApnEnvironment, deviceName: string | null, events: NotificationEvent[] | null, createdAt: number, lastSeenAt: number }[]> {
    const rows = await getUsersDb().prepare(`SELECT * FROM apn_devices WHERE userId = ? ORDER BY createdAt ASC`).all(userId) as DeviceRow[];
    return rows.map(({ platform, kind, environment, deviceName, events, createdAt, lastSeenAt }) => ({
        platform, kind, environment, deviceName, events: parseEvents(events), createdAt: Number(createdAt), lastSeenAt: Number(lastSeenAt)
    }));
}

/**
 * Retention sweep (server/plugins/retentionJobs.ts): tokens whose login is gone (expired, revoked, deleted),
 * devices not seen in `staleDays`, and update tokens for activities that can no longer receive anything.
 */
export async function sweepApnTokens(staleDays: number): Promise<void> {
    const db = getUsersDb();
    const orphanFilter = `sessionId NOT IN (SELECT id FROM sessions WHERE revokedAt IS NULL)`;
    await db.prepare(`DELETE FROM apn_devices WHERE ${orphanFilter}`).run();
    await db.prepare(`DELETE FROM apn_activity_tokens WHERE ${orphanFilter}`).run();
    if (staleDays > 0) {
        await db.prepare(`DELETE FROM apn_devices WHERE lastSeenAt < ?`).run(Date.now() - staleDays * 86_400_000);
    }
    // finished requests and delivered release countdowns have already been sent their `end`
    await db.prepare(`
        DELETE FROM apn_activity_tokens WHERE kind = 'request'
          AND refId NOT IN (SELECT id FROM requests WHERE status NOT IN ('completed', 'failed', 'denied', 'cancelled'))
    `).run();
    await db.prepare(`
        DELETE FROM apn_activity_tokens WHERE kind = 'release'
          AND refId NOT IN (SELECT id FROM release_subscriptions WHERE notifiedAt IS NULL OR notifiedAt > ?)
    `).run(Date.now() - 86_400_000);
    // Now Playing sessions live only in this process's memory; anything older than a day is long over
    await db.prepare(`DELETE FROM apn_activity_tokens WHERE kind = 'nowplaying' AND createdAt < ?`).run(Date.now() - 86_400_000);
}

async function deviceTargets(userIds: string[], kind: ApnDeviceKind, event?: NotificationEvent | "custom" | "featured", excludeSessionIds?: ReadonlySet<string> | string): Promise<(ApnTarget & { sessionId: string, userId: string })[]> {
    const excluded = typeof excludeSessionIds === "string" ? new Set([excludeSessionIds]) : excludeSessionIds;
    if (userIds.length === 0) return [];
    const placeholders = userIds.map(() => "?").join(", ");
    const rows = await getUsersDb().prepare(
        `SELECT token, environment, platform, sessionId, userId, events FROM apn_devices WHERE kind = ? AND userId IN (${placeholders})`
    ).all(kind, ...userIds) as (ApnTarget & { sessionId: string, userId: string, events: string | null })[];
    return rows
        .filter((row) => !excluded?.has(row.sessionId))
        .filter((row) => {
            // a hand-written notification or a featured track is not one of the events a device can filter out
            // (featured tracks have their own account-wide switch, Settings -> Notifications)
            if (!event || !isNotificationEvent(event)) return true;
            const events = parseEvents(row.events);
            return events === null || events.includes(event);
        });
}

// ---------------------------------------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------------------------------------

function deadApnTokens(failures: ResponseFailure[]): string[] {
    return failures
        .filter((f) => f.status === 410 || DEAD_TOKEN_REASONS.has(f.response?.reason ?? ""))
        .map((f) => f.device.toLowerCase());
}

/** deletes every row holding one of these tokens (already normalized: APNs lowercased, FCM as-is) */
async function pruneDeadTokens(dead: string[]): Promise<void> {
    if (dead.length === 0) return;
    const placeholders = dead.map(() => "?").join(", ");
    const db = getUsersDb();
    await db.prepare(`DELETE FROM apn_devices WHERE token IN (${placeholders})`).run(...dead);
    await db.prepare(`DELETE FROM apn_activity_tokens WHERE token IN (${placeholders})`).run(...dead);
}

interface SendOutcome {
    /** APNs asked us to slow down (429 / 503 / ...) */
    throttled: boolean
}

const THROTTLE_REASONS = new Set(["TooManyRequests", "ServiceUnavailable", "Shutdown", "InternalServerError"]);

/** one push, built for each service on demand (only the services with targets build theirs) */
interface PushMessage {
    apns: () => Notification,
    fcm: () => FcmMessage
}

/**
 * Sends one push to every target: iOS targets through APNs grouped by environment, Android targets through
 * FCM one token at a time. Dead tokens of both services are deleted. Never throws.
 */
async function send(targets: ApnTarget[], message: PushMessage, label: string): Promise<SendOutcome> {
    const outcome: SendOutcome = { throttled: false };
    if (targets.length === 0) return outcome;
    const dead: string[] = [];

    if (apnEnabled()) {
        const byEnvironment = new Map<ApnEnvironment, string[]>();
        for (const { token, environment, platform } of targets) {
            if (platform === "android") continue;
            const list = byEnvironment.get(environment) ?? [];
            if (!list.includes(token)) list.push(token);
            byEnvironment.set(environment, list);
        }

        for (const [environment, tokens] of byEnvironment) {
            try {
                const result = await getProvider(environment).send(message.apns(), tokens);
                if (result.failed.length > 0) {
                    for (const failure of result.failed) {
                        console.warn(`[apn] ${label} to …${failure.device.slice(-8)} failed: ${failure.response?.reason ?? failure.error?.message ?? failure.status}`);
                        if (failure.status === 429 || failure.status === 503 || THROTTLE_REASONS.has(failure.response?.reason ?? "")) outcome.throttled = true;
                    }
                    dead.push(...deadApnTokens(result.failed));
                }
            } catch (err) {
                console.error(`[apn] ${label} (${environment}) failed:`, err);
            }
        }
    }

    const androidTokens = [...new Set(targets.filter((t) => t.platform === "android").map((t) => t.token))];
    if (androidTokens.length > 0 && fcmEnabled()) {
        const fcmMessage = message.fcm();
        const results = await Promise.all(androidTokens.map((token) => sendFcm(token, fcmMessage)));
        for (const result of results) {
            if (result.ok) continue;
            console.warn(`[fcm] ${label} to …${result.token.slice(-8)} failed: ${result.reason ?? result.status}`);
            if (result.throttled) outcome.throttled = true;
            if (result.dead) dead.push(result.token);
        }
    }

    await pruneDeadTokens(dead).catch((err) => console.error("[push] could not prune dead tokens:", err));
    return outcome;
}

function baseNotification(pushType: ApnPushType, topicSuffix: string | null, priority: number = 10): Notification {
    const notif = new Notification();
    notif.pushType = pushType as NotificationPushType;
    notif.topic = topicSuffix ? `${bundleId()}${topicSuffix}` : bundleId();
    notif.priority = priority;
    return notif;
}

const unixSeconds = (ms: number = Date.now()) => Math.floor(ms / 1000);

// ---------------------------------------------------------------------------------------------------------
// alerts
// ---------------------------------------------------------------------------------------------------------

/** an alert for both platforms (fcmPayload.ts); on iOS the deep-link `data` lands under the top-level `nafyn` key */
export type ApnAlert = PushAlert;

function alertNotification(alert: ApnAlert): Notification {
    const notif = baseNotification("alert", null);
    notif.sound = "default";
    notif.aps.alert = {
        title: alert.title,
        body: alert.body,
        ...(alert.titleLocKey ? { "title-loc-key": alert.titleLocKey, "title-loc-args": alert.locArgs ?? [] } : {}),
        ...(alert.locKey ? { "loc-key": alert.locKey, "loc-args": alert.locArgs ?? [] } : {})
    };
    if (alert.threadId) notif.threadId = alert.threadId;
    if (alert.category) notif.aps.category = alert.category;
    if (typeof alert.badge === "number") notif.badge = alert.badge;
    if (alert.imageUrl) notif.aps["mutable-content"] = 1;
    notif.payload = { nafyn: { ...(alert.data ?? {}), imageUrl: alert.imageUrl ?? undefined } };
    return notif;
}

function alertMessage(alert: ApnAlert): PushMessage {
    return { apns: () => alertNotification(alert), fcm: () => fcmAlertMessage(alert) };
}

/** Sends an alert to one or more raw APNs device tokens. */
export async function sendNotification(deviceTokens: string | string[], alert: ApnAlert, environment: ApnEnvironment = defaultEnvironment()): Promise<void> {
    const tokens = Array.isArray(deviceTokens) ? deviceTokens : [deviceTokens];
    await send(tokens.map((token) => ({ token, environment, platform: "ios" as const })), alertMessage(alert), "alert");
}

/** what one person's copy of an alert adds: their unread count (the app icon badge) and their inbox row */
export interface PerUserAlert {
    badge: number,
    notificationId?: string
}

/**
 * Sends an alert to every `alert` device of `userIds` that hasn't filtered `event` out. Devices whose login id
 * is in `excludeSessionIds` are skipped (e.g. the ones already telling the person through a Live Activity).
 * With `perUser`, each person's devices get their own copy: badge = their unread count, `notificationId` in the
 * deep-link data (so opening the push marks that inbox row read).
 */
export async function sendNotificationToUsers(userIds: string[], event: NotificationEvent | "custom" | "featured", alert: ApnAlert, excludeSessionIds?: ReadonlySet<string>, perUser?: ReadonlyMap<string, PerUserAlert>): Promise<void> {
    if (!pushEnabled()) return;
    const targets = await deviceTargets(userIds, "alert", event, excludeSessionIds);
    if (!perUser) {
        await send(targets, alertMessage(alert), `alert ${event}`);
        return;
    }

    const byUser = new Map<string, ApnTarget[]>();
    for (const target of targets) byUser.set(target.userId, [...(byUser.get(target.userId) ?? []), target]);
    await Promise.all([...byUser].map(([userId, userTargets]) => {
        const extra = perUser.get(userId);
        const own: ApnAlert = extra
            ? { ...alert, badge: extra.badge, data: { ...(alert.data ?? {}), ...(extra.notificationId ? { notificationId: extra.notificationId } : {}) } }
            : alert;
        return send(userTargets, alertMessage(own), `alert ${event}`);
    }));
}

/** Sends an alert to one device: the one behind this login. */
export async function sendNotificationToSession(userId: string, sessionId: string, alert: ApnAlert): Promise<void> {
    if (!pushEnabled()) return;
    const targets = (await deviceTargets([userId], "alert")).filter((target) => target.sessionId === sessionId);
    await send(targets, alertMessage(alert), "alert to one session");
}

/**
 * The unread count changed without a new notification (read / unread from another device): sets the app icon
 * badge on every device of these people, silently (no alert, no sound).
 */
export async function sendBadgeToUsers(badges: ReadonlyMap<string, number>): Promise<void> {
    if (!pushEnabled() || badges.size === 0) return;
    const targets = await deviceTargets([...badges.keys()], "alert");
    const byUser = new Map<string, ApnTarget[]>();
    for (const target of targets) byUser.set(target.userId, [...(byUser.get(target.userId) ?? []), target]);
    await Promise.all([...byUser].map(([userId, userTargets]) => {
        const count = badges.get(userId) ?? 0;
        return send(userTargets, {
            apns: () => {
                // a silent background push (no alert, sound or badge key: Apple refuses them there): it wakes the app,
                // which sets its own badge and takes the notifications that were read elsewhere out of the shade
                const notif = baseNotification("background", null, 5);
                notif.contentAvailable = true;
                notif.payload = { nafyn: { event: "badge", unread: count } };
                return notif;
            },
            fcm: () => fcmBadgeMessage(count)
        }, "badge");
    }));
}

// ---------------------------------------------------------------------------------------------------------
// diagnostics: `bun run apn:test` (scripts/apn-test.ts)
// ---------------------------------------------------------------------------------------------------------

export interface ApnTestResult {
    token: string,
    environment: ApnEnvironment,
    /** Apple accepted the push for delivery. That is not the same as it being shown on the device. */
    accepted: boolean,
    status: number | null,
    reason: string | null,
    hint: string | null
}

// Apple's rejection reasons, with what usually causes each one in a Nafyn setup
const FAILURE_HINTS: Record<string, string> = {
    BadDeviceToken: "The token is malformed, or belongs to the other APNs environment (Xcode debug builds are sandbox, TestFlight/App Store are production), or to another app.",
    DeviceTokenNotForTopic: "The token was issued to an app with a different bundle ID than APN_BUNDLE_ID.",
    TopicDisallowed: "This key may not push for APN_BUNDLE_ID. Check the bundle ID, and that the key has the APNs service enabled.",
    BadTopic: "APN_BUNDLE_ID is not a valid topic.",
    MissingTopic: "APN_BUNDLE_ID is empty.",
    InvalidProviderToken: "Apple rejected the signing key: APN_KEY_ID and APN_TEAM_ID don't match the .p8 file.",
    MissingProviderToken: "No signing token was sent - the .p8 key could not be read.",
    ExpiredProviderToken: "The signing token expired. Check this machine's clock.",
    Forbidden: "The key is not authorised for this app. Check APN_TEAM_ID and that the key belongs to that team.",
    Unregistered: "The app was uninstalled, or the token is no longer valid. The app has to register a new one.",
    ExpiredToken: "The token expired. The app has to register a new one.",
    TooManyProviderTokenUpdates: "Too many signing tokens were minted in a short time. Wait a few minutes.",
    PayloadTooLarge: "The payload is over Apple's size limit.",
    InternalServerError: "Apple-side error, try again.",
    ServiceUnavailable: "Apple-side error, try again."
};

/**
 * Sends one plain alert to one token and reports exactly what Apple answered.
 *
 * Deliberately NOT sendNotification(): that path deletes a token from apn_devices on BadDeviceToken, and the
 * commonest cause of that answer when testing is asking the wrong environment - which would wipe a perfectly
 * good registration. A diagnostic must never change state.
 */
export async function sendTestAlert(token: string, environment: ApnEnvironment, message: string = "APNs is working"): Promise<ApnTestResult> {
    const base = { token, environment, accepted: false, status: null, reason: null, hint: null };
    if (!apnEnabled()) {
        return { ...base, reason: "NotConfigured", hint: "APN_KEY_ID, APN_TEAM_ID or the .p8 key is missing. Run `bun run check:env`." };
    }

    const notif = baseNotification("alert", null);
    notif.sound = "default";
    notif.aps.alert = { title: "Nafyn", body: message };
    notif.payload = { nafyn: { event: "test" } };

    try {
        const result = await getProvider(environment).send(notif, [token]);
        const failure = result.failed[0];
        if (!failure) return { ...base, accepted: true };

        const reason = failure.response?.reason ?? failure.error?.message ?? null;
        return { ...base, status: failure.status ?? null, reason, hint: reason ? FAILURE_HINTS[reason] ?? null : null };
    } catch (err) {
        return {
            ...base,
            reason: err instanceof Error ? err.message : "Unknown error",
            hint: "Could not complete the request. Check the .p8 key is readable, and that this machine can reach api.push.apple.com and api.sandbox.push.apple.com on port 443."
        };
    }
}

/** the `alert` tokens a user registered through the iOS (or Android) app, with the environment each one belongs to */
export async function listAlertTargetsForUsername(username: string, platform: PushPlatform = "ios"): Promise<{ token: string, environment: ApnEnvironment, deviceName: string | null }[] | null> {
    const db = getUsersDb();
    const user = await db.prepare(`SELECT id FROM users WHERE username = ?`).get(username) as { id: string } | undefined;
    if (!user) return null;
    return await db.prepare(
        `SELECT token, environment, deviceName FROM apn_devices WHERE userId = ? AND kind = 'alert' AND platform = ? ORDER BY lastSeenAt DESC`
    ).all(user.id, platform) as { token: string, environment: ApnEnvironment, deviceName: string | null }[];
}

/** closes the HTTP/2 connections so a one-shot script can exit */
export async function shutdownApn(): Promise<void> {
    await Promise.allSettled([...providers.values()].map((provider) => provider.shutdown()));
    providers.clear();
}

// ---------------------------------------------------------------------------------------------------------
// Live Activities
// ---------------------------------------------------------------------------------------------------------

/** static attributes of a request's Live Activity (NafynRequestActivityAttributes) */
export interface RequestActivityAttributes {
    requestId: string,
    type: "album" | "track",
    title: string,
    artistName: string,
    coverArt: string | null
}

/** NafynRequestActivityAttributes.ContentState */
export interface RequestActivityState {
    stage: "waiting" | "searching" | "downloading" | "processing" | "completed" | "failed",
    message: string | null,
    trackTitle: string | null,
    trackIndex: number | null,
    trackCount: number | null,
    /** 0...1 for the current track's download, null when unknown */
    progress: number | null,
    etaSeconds: number | null
}

/** static attributes of a release countdown (NafynReleaseCountdownAttributes) */
export interface ReleaseActivityAttributes {
    subscriptionId: string,
    musicbrainzId: string,
    type: "album" | "track",
    title: string,
    artistName: string,
    coverArt: string | null
}

/**
 * NafynReleaseCountdownAttributes.ContentState. `releaseAt` is UNIX seconds - declare it as a TimeInterval on
 * the Swift side and convert with Date(timeIntervalSince1970:): ActivityKit decodes content-state with a
 * default JSONDecoder, whose Date strategy counts from 2001, not 1970.
 */
export interface ReleaseActivityState {
    releaseAt: number,
    released: boolean
}

interface LiveActivityOptions {
    event: "start" | "update" | "end",
    contentState: object,
    attributesType?: string,
    attributes?: object,
    alert?: { title: string, body: string },
    staleDateMs?: number,
    dismissalDateMs?: number,
    priority?: number
}

/** a Live Activity push for iOS and the matching Live Update message for Android (`refId` = request / subscription id) */
function activityMessage(kind: FcmActivityKind, refId: string, options: LiveActivityOptions): PushMessage {
    return {
        apns: () => liveActivityNotification(options),
        fcm: () => fcmActivityMessage({
            kind,
            refId,
            event: options.event,
            contentState: options.contentState,
            attributes: options.attributes,
            alert: options.alert,
            staleDateMs: options.staleDateMs,
            dismissalDateMs: options.dismissalDateMs,
            priority: options.priority
        })
    };
}

function liveActivityNotification(options: LiveActivityOptions): Notification {
    const notif = baseNotification("liveactivity", ".push-type.liveactivity", options.priority ?? 10);
    notif.aps.timestamp = unixSeconds();
    notif.aps.event = options.event;
    notif.aps["content-state"] = options.contentState;
    if (options.attributesType) notif.aps["attributes-type"] = options.attributesType;
    if (options.attributes) notif.aps.attributes = options.attributes;
    // a push-to-start must carry an alert; elsewhere it lights the screen up for important transitions only
    if (options.alert) notif.aps.alert = options.alert;
    if (options.staleDateMs) notif.aps["stale-date"] = unixSeconds(options.staleDateMs);
    if (options.dismissalDateMs) notif.aps["dismissal-date"] = unixSeconds(options.dismissalDateMs);
    return notif;
}

// ---------------------------------------------------------------------------------------------------------
// request Live Activity pacing
//
// A user has at most ONE request activity (see startRequestActivity), but iOS budgets updates per *app*, and
// the pushes of ten requests used to exhaust that budget and freeze every Live Activity for minutes. So all
// pushes of one user go through one queue: one push per ACTIVITY_PUSH_MIN_GAP_MS, the
// newest state per request replaces an older pending one, urgent jobs (start, outcome, end) go first, only
// one priority 10 update per ACTIVITY_HIGH_PRIORITY_MIN_GAP_MS (the rest at priority 5), a hung push times out,
// and a 429/503 from APNs pauses progress traffic with a growing backoff.
// ---------------------------------------------------------------------------------------------------------

/** lower runs first */
const JOB_URGENT = 0;
const JOB_IMPORTANT = 1;
const JOB_PROGRESS = 2;

interface ActivityJob {
    priority: number,
    run: () => Promise<SendOutcome>,
    settle: () => void
}

interface UserPacer {
    jobs: Map<string, ActivityJob>,
    nextAt: number,
    timer: ReturnType<typeof setTimeout> | null,
    busy: boolean
}

const pacers = new Map<string, UserPacer>();
const lastHighPriorityAt = new Map<string, number>();
let activityBackoffUntil = 0;
let activityBackoffMs = 0;

/**
 * Queues a push for `userId`. A pending job with the same key is replaced by this one (its promise resolves
 * without having run). The returned promise resolves once the job ran, was replaced or was dropped.
 */
function enqueueActivityJob(userId: string, key: string, priority: number, run: () => Promise<SendOutcome>): Promise<void> {
    let pacer = pacers.get(userId);
    if (!pacer) {
        pacer = { jobs: new Map(), nextAt: 0, timer: null, busy: false };
        pacers.set(userId, pacer);
    }
    return new Promise<void>((settle) => {
        const previous = pacer!.jobs.get(key);
        previous?.settle();
        pacer!.jobs.set(key, { priority: previous ? Math.min(previous.priority, priority) : priority, run, settle });
        pumpActivityJobs(userId, pacer!);
    });
}

function pumpActivityJobs(userId: string, pacer: UserPacer): void {
    if (pacer.timer || pacer.busy) return;

    const now = Date.now();
    const backingOff = now < activityBackoffUntil;
    if (backingOff) {
        // progress is disposable, the next one carries newer numbers anyway
        for (const [key, job] of pacer.jobs) {
            if (job.priority !== JOB_PROGRESS) continue;
            pacer.jobs.delete(key);
            job.settle();
        }
    }
    if (pacer.jobs.size === 0) {
        pacers.delete(userId);
        for (const [id, at] of lastHighPriorityAt) {
            if (now - at > ACTIVITY_HIGH_PRIORITY_MIN_GAP_MS) lastHighPriorityAt.delete(id);
        }
        return;
    }

    const wait = Math.max(0, pacer.nextAt - now, backingOff ? activityBackoffUntil - now : 0);
    pacer.timer = setTimeout(async () => {
        pacer.timer = null;
        // chosen only now, so a job queued during the wait can still jump ahead
        let chosenKey: string | null = null;
        for (const [key, job] of pacer.jobs) {
            if (chosenKey === null || job.priority < pacer.jobs.get(chosenKey)!.priority) chosenKey = key;
        }
        const job = chosenKey === null ? null : pacer.jobs.get(chosenKey)!;
        if (chosenKey !== null) pacer.jobs.delete(chosenKey);

        pacer.busy = true;
        if (job) {
            let guard: ReturnType<typeof setTimeout> | undefined;
            try {
                const outcome = await Promise.race([
                    job.run(),
                    new Promise<null>((resolve) => { guard = setTimeout(() => resolve(null), ACTIVITY_PUSH_TIMEOUT_MS); })
                ]);
                if (outcome === null) {
                    console.warn(`[apn] request activity push for ${userId} got no answer in ${ACTIVITY_PUSH_TIMEOUT_MS / 1000}s, moving on`);
                } else if (outcome.throttled) {
                    activityBackoffMs = Math.min(Math.max(ACTIVITY_BACKOFF_MIN_MS, activityBackoffMs * 2), ACTIVITY_BACKOFF_MAX_MS);
                    activityBackoffUntil = Date.now() + activityBackoffMs;
                    console.warn(`[apn] APNs is throttling Live Activity pushes, pausing progress for ${activityBackoffMs / 1000}s`);
                } else {
                    activityBackoffMs = 0;
                }
            } catch (err) {
                console.error("[apn] request activity push failed:", err);
            } finally {
                clearTimeout(guard);
                job.settle();
            }
        }
        pacer.busy = false;
        pacer.nextAt = Date.now() + ACTIVITY_PUSH_MIN_GAP_MS;
        pumpActivityJobs(userId, pacer);
    }, wait);
    pacer.timer.unref?.();
}

// last update sent per request, to keep within Apple's Live Activity update budget
const requestActivityThrottle = new Map<string, { userId: string, sentAt: number, stage: string, trackIndex: number | null, trackCount: number | null }>();

// One request Live Activity per user. `activeRequestByUser` is the request whose activity the user's devices
// show; `finishingRequestActivities` holds the requests whose outcome is on screen (final update sent, end
// still pending) with a promise that settles once that activity is gone, which is what the *next* request of
// the same user waits for before it starts, so two activities never overlap on the lock screen.
interface FinishingActivity { done: Promise<void>, settle: () => void }
const finishingRequestActivities = new Map<string, FinishingActivity>();
const activeRequestByUser = new Map<string, string>();

function settleFinishing(requestId: string): void {
    const finishing = finishingRequestActivities.get(requestId);
    finishingRequestActivities.delete(requestId);
    finishing?.settle();
}

/**
 * Called synchronously the moment the pipeline is done with a request (before any await), so that whatever
 * request the pipeline starts next already finds this one "finishing" and waits for its outcome to be shown
 * instead of cutting it off. A no-op for a request that has no activity.
 */
export function announceRequestActivityEnd(requestId: string): void {
    if (!pushEnabled() || finishingRequestActivities.has(requestId)) return;
    if (![...activeRequestByUser.values()].includes(requestId)) return;
    let settle!: () => void;
    const done = new Promise<void>((resolve) => { settle = resolve; });
    finishingRequestActivities.set(requestId, { done, settle });
    // safety net: endRequestActivity settles it, but nothing may keep a user's next activity waiting forever
    setTimeout(() => settleFinishing(requestId), REQUEST_ACTIVITY_OUTCOME_MS * 6).unref?.();
}

/** Records that a request activity was just pushed to; the stale sweep measures from here. */
async function touchRequestActivity(requestId: string): Promise<void> {
    await getUsersDb().prepare(`UPDATE apn_activity_tokens SET updatedAt = ? WHERE kind = 'request' AND refId = ?`).run(Date.now(), requestId);
}

/** Ends one request's activity right away (no outcome shown) and forgets its tokens. */
async function endRequestActivityNow(userId: string, requestId: string): Promise<void> {
    requestActivityThrottle.delete(requestId);
    if (activeRequestByUser.get(userId) === requestId) activeRequestByUser.delete(userId);
    const targets = await activityTargets("request", requestId);
    if (targets.length > 0) {
        const state: RequestActivityState = {
            stage: "processing", message: null, trackTitle: null, trackIndex: null, trackCount: null, progress: null, etaSeconds: null
        };
        await enqueueActivityJob(userId, `end:${requestId}`, JOB_URGENT, () => send(targets, activityMessage("request", requestId, {
            event: "end",
            contentState: state,
            dismissalDateMs: Date.now(),
            priority: 10
        }), "request activity end"));
    }
    await deleteActivityTokens("request", requestId);
    settleFinishing(requestId);
}

/** Before a new request activity starts: wait out the previous outcome, then end anything else the user still has. */
async function retireOtherRequestActivities(userId: string, keepRequestId: string): Promise<void> {
    const previous = activeRequestByUser.get(userId);
    const finishing = previous && previous !== keepRequestId ? finishingRequestActivities.get(previous) : undefined;
    if (finishing) {
        let guard: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([finishing.done, new Promise<void>((resolve) => { guard = setTimeout(resolve, REQUEST_ACTIVITY_OUTCOME_MS * 2); })]);
        clearTimeout(guard);
    }
    const others = await getUsersDb().prepare(
        `SELECT DISTINCT refId FROM apn_activity_tokens WHERE kind = 'request' AND userId = ? AND refId <> ?`
    ).all(userId, keepRequestId) as { refId: string }[];
    for (const { refId } of others) await endRequestActivityNow(userId, refId);
}

/**
 * Ends every request Live Activity that has not been pushed to for REQUEST_ACTIVITY_STALE_MS and removes it
 * from the lock screen. The request itself is left alone: it may well still be running. Activities whose
 * outcome is on screen are skipped (their own end is already scheduled). Returns how many were ended.
 */
export async function sweepStaleRequestActivities(now = Date.now()): Promise<number> {
    if (!pushEnabled()) return 0;
    const rows = await getUsersDb().prepare(`
        SELECT userId, refId FROM apn_activity_tokens WHERE kind = 'request'
        GROUP BY userId, refId HAVING MAX(COALESCE(updatedAt, createdAt)) < ?
    `).all(now - REQUEST_ACTIVITY_STALE_MS) as { userId: string, refId: string }[];
    let ended = 0;
    for (const { userId, refId } of rows) {
        if (finishingRequestActivities.has(refId)) continue;
        await endRequestActivityNow(userId, refId);
        ended++;
    }
    return ended;
}

/**
 * Starts the requester's request progress Live Activity (push-to-start). A user has at most one: the previous
 * request's activity is waited for (its outcome is on screen for a few seconds) or ended first.
 */
export async function startRequestActivity(requesterId: string, attributes: RequestActivityAttributes): Promise<void> {
    if (!pushEnabled()) return;
    await retireOtherRequestActivities(requesterId, attributes.requestId);
    activeRequestByUser.set(requesterId, attributes.requestId);
    const targets = await deviceTargets([requesterId], "la-start:request");
    const state: RequestActivityState = {
        stage: "searching", message: null, trackTitle: null, trackIndex: null, trackCount: null, progress: null, etaSeconds: null
    };
    requestActivityThrottle.set(attributes.requestId, { userId: requesterId, sentAt: Date.now(), stage: state.stage, trackIndex: null, trackCount: null });
    await recordAndroidActivities(requesterId, targets, "request", attributes.requestId);
    await enqueueActivityJob(requesterId, `start:${attributes.requestId}`, JOB_URGENT, () => send(targets, activityMessage("request", attributes.requestId, {
        event: "start",
        attributesType: REQUEST_ACTIVITY_TYPE,
        attributes,
        contentState: state,
        alert: { title: attributes.title, body: "Searching for your music" }
    }), "request activity start"));
}

/** Pushes download progress to a running request Live Activity, throttled. Terminal stages go through endRequestActivity. */
export async function updateRequestActivity(event: DownloadProgressEvent): Promise<void> {
    if (!pushEnabled()) return;
    // the outcome is already on screen; a straggling progress event must not overwrite it
    if (finishingRequestActivities.has(event.requestId)) return;
    // per-track "completed"/"failed" events arrive in the middle of an album; only the request-level end
    // (endRequestActivity, called once the whole pipeline is done) may end the activity
    if ((event.stage === "completed" || event.stage === "failed") && event.trackIndex === undefined) return;
    // a cancelled request's activity is ended by notifyRequestCancelled
    if (event.stage === "cancelled") return;

    const last = requestActivityThrottle.get(event.requestId);
    const now = Date.now();
    const trackIndex = event.trackIndex ?? null;
    const trackCount = event.trackCount ?? null;
    // what the person should notice (the stage or the track (count) changing) is "important"; everything else
    // is the 0...1 download progress of the current track, which waits for an interval that grows with the
    // number of activities the user has running (they share one budget).
    const important = !last || last.stage !== event.stage || last.trackIndex !== trackIndex || last.trackCount !== trackCount;
    if (!important) {
        let running = 0;
        for (const entry of requestActivityThrottle.values()) if (entry.userId === last.userId) running++;
        if (now - last.sentAt < REQUEST_UPDATE_MIN_INTERVAL_MS * Math.min(Math.max(running, 1), 4)) return;
    }

    const targets = await activityTargetsWithUser("request", event.requestId);
    const userId = targets[0]?.userId;
    if (!userId) return;
    requestActivityThrottle.set(event.requestId, { userId, sentAt: now, stage: event.stage, trackIndex, trackCount });

    // a per-track "completed" between album tracks reads as "processing" from the outside: the request isn't done
    const stage: RequestActivityState["stage"] = event.stage === "completed" || event.stage === "failed" ? "processing" : event.stage;
    const state: RequestActivityState = {
        stage,
        message: event.message ?? null,
        trackTitle: event.trackTitle ?? null,
        trackIndex,
        trackCount,
        progress: event.totalBytes ? Math.min(1, (event.bytesDownloaded ?? 0) / event.totalBytes) : null,
        etaSeconds: event.etaSeconds ?? null
    };
    await enqueueActivityJob(userId, `update:${event.requestId}`, important ? JOB_IMPORTANT : JOB_PROGRESS, async () => {
        // still running? (the outcome may have gone out while this waited its turn)
        if (finishingRequestActivities.has(event.requestId)) return { throttled: false };
        const current = await activityTargets("request", event.requestId);
        if (current.length === 0) return { throttled: false };
        const sentAt = Date.now();
        const high = important && sentAt - (lastHighPriorityAt.get(userId) ?? 0) >= ACTIVITY_HIGH_PRIORITY_MIN_GAP_MS;
        if (high) lastHighPriorityAt.set(userId, sentAt);
        const outcome = await send(current, activityMessage("request", event.requestId, {
            event: "update",
            contentState: state,
            priority: high ? 10 : 5
        }), "request activity update");
        if (!outcome.throttled) await touchRequestActivity(event.requestId);
        return outcome;
    });
}

/**
 * Shows a request's outcome and then removes its Live Activity.
 *
 * Ending an activity takes its Dynamic Island presentation away immediately, so the outcome goes out first as
 * a priority 10 `update` carrying an alert (which expands the island), and 5 seconds later the `end` follows
 * with a dismissal date of now, which also removes it from the lock screen instead of leaving it there.
 * Resolves once the outcome update is sent; the end is a timer (lost if the process dies in that window, in
 * which case iOS' own limits end the activity eventually).
 *
 * Returns the logins that were running this activity, so the caller can skip the plain alert on them.
 */
export async function endRequestActivity(requestId: string, outcome: "completed" | "failed", message: string | null = null, alert?: { title: string, body: string }): Promise<Set<string>> {
    requestActivityThrottle.delete(requestId);
    if (!pushEnabled()) return new Set();
    const targets = await activityTargetsWithUser("request", requestId);
    if (targets.length === 0) {
        for (const [id, active] of activeRequestByUser) if (active === requestId) activeRequestByUser.delete(id);
        settleFinishing(requestId);
        return new Set();
    }
    const userId = targets[0]!.userId;
    const sessionIds = await activitySessionIds("request", requestId);

    const state: RequestActivityState = {
        stage: outcome, message, trackTitle: null, trackIndex: null, trackCount: null, progress: outcome === "completed" ? 1 : null, etaSeconds: null
    };
    announceRequestActivityEnd(requestId);
    await enqueueActivityJob(userId, `update:${requestId}`, JOB_URGENT, () => send(targets, activityMessage("request", requestId, {
        event: "update",
        contentState: state,
        alert,
        priority: 10
    }), "request activity outcome"));

    const timer = setTimeout(async () => {
        try {
            // fresh read: the activity's update token may have been replaced since
            const current = await activityTargets("request", requestId);
            await enqueueActivityJob(userId, `end:${requestId}`, JOB_URGENT, () => send(current.length > 0 ? current : targets, activityMessage("request", requestId, {
                event: "end",
                contentState: state,
                dismissalDateMs: Date.now(),
                priority: 10
            }), "request activity end"));
            await deleteActivityTokens("request", requestId);
        } catch (err) {
            console.error("[apn] request activity end failed:", err);
        } finally {
            if (activeRequestByUser.get(userId) === requestId) activeRequestByUser.delete(userId);
            settleFinishing(requestId);
        }
    }, REQUEST_ACTIVITY_OUTCOME_MS);
    timer.unref?.();

    return sessionIds;
}

/** Starts the release countdown Live Activity on the subscriber's devices (push-to-start). */
export async function startReleaseActivity(userId: string, attributes: ReleaseActivityAttributes, releaseAtMs: number): Promise<void> {
    if (!pushEnabled()) return;
    const targets = await deviceTargets([userId], "la-start:release");
    const state: ReleaseActivityState = { releaseAt: unixSeconds(releaseAtMs), released: false };
    await recordAndroidActivities(userId, targets, "release", attributes.subscriptionId);
    await send(targets, activityMessage("release", attributes.subscriptionId, {
        event: "start",
        attributesType: RELEASE_ACTIVITY_TYPE,
        attributes,
        contentState: state,
        staleDateMs: releaseAtMs,
        alert: { title: attributes.title, body: `${attributes.artistName} - out in less than 3 hours` }
    }), "release activity start");
}

/** At release: flips the countdown to "out now" and lets it linger for an hour. */
export async function endReleaseActivity(subscriptionId: string, releaseAtMs: number): Promise<void> {
    if (!pushEnabled()) return;
    const targets = await activityTargets("release", subscriptionId);
    if (targets.length === 0) return;
    const state: ReleaseActivityState = { releaseAt: unixSeconds(releaseAtMs), released: true };
    await send(targets, activityMessage("release", subscriptionId, {
        event: "end",
        contentState: state,
        dismissalDateMs: Math.max(Date.now(), releaseAtMs) + RELEASE_ACTIVITY_LINGER_MS
    }), "release activity end");
    await deleteActivityTokens("release", subscriptionId);
}

// ---------------------------------------------------------------------------------------------------------
// Now Playing remote sessions (iOS 27, NowPlaying framework)
// ---------------------------------------------------------------------------------------------------------
//
// When a Nafyn Unity master is playing somewhere else (a browser tab, say), every other Apple device on the
// account is a potential Unity slave - it gets a remote media session in its system Now Playing UI, driven
// from here: `start` to the device's push-to-start token, then `update`/`end` to the per-session token the app
// sends back (POST /api/v1/user/activities, kind "nowplaying", refId = the session id from `attributes.id`).
// The device that *is* the master plays locally and never gets one.
//
// Unity's master broadcasts its full player state about once a second. That cadence is for open sockets; push
// budgets are far tighter, so only a meaningful change (track, play/pause, queue length, volume, or a seek that
// doesn't match where the clock says playback should be) becomes a push. Like the Unity registry itself this is
// per-process memory, which matches Unity's own single-instance constraint.

/** the slice of a Unity master's PlayerState (app/composables/usePlayer.ts) that remote sessions use */
export interface UnityPlayerState {
    queue?: { id?: string, title?: string, artistName?: string, album?: string | null, coverArt?: string | null, duration?: number }[],
    currentIndex?: number,
    isPlaying?: boolean,
    currentTime?: number,
    duration?: number,
    volume?: number,
    muted?: boolean
}

/** payload `aps.attributes` - matches Apple's "Publishing remote media sessions" sample, decoded by the app */
export interface NowPlayingAttributes {
    id: string,
    devices?: { id: string, name: string, type: "computer" | "phone" | "tablet" | "speaker", volume: number }[],
    isPlaying?: boolean,
    currentTrackIndex?: number,
    queueCount?: number,
    elapsedTime?: number,
    /** ISO 8601 instant `elapsedTime` was sampled at */
    timestamp?: string,
    currentTrack?: {
        id: string,
        title: string,
        artist: string,
        album: string | null,
        duration: number,
        artworkURL: string | null
    }
}

interface NowPlayingSession {
    id: string,
    masterSessionId: string,
    masterLabel: string,
    startedSessions: Set<string>,
    last: { trackId: string | null, isPlaying: boolean, queueCount: number, volume: number, elapsed: number, at: number } | null,
    unityEnabled: { value: boolean, checkedAt: number } | null
}

const nowPlaying = new Map<string, NowPlayingSession>();
const SEEK_TOLERANCE_S = 3;
const UNITY_SETTING_TTL_MS = 60_000;

function deviceType(label: string): "computer" | "phone" | "tablet" | "speaker" {
    if (/iPad|Tablet/i.test(label)) return "tablet";
    if (/iPhone|Android|iOS|Mobile/i.test(label)) return "phone";
    return "computer";
}

function buildAttributes(session: NowPlayingSession, state: UnityPlayerState): NowPlayingAttributes {
    const queue = state.queue ?? [];
    const index = state.currentIndex ?? 0;
    const track = queue[index];
    const volume = state.muted ? 0 : Math.max(0, Math.min(1, state.volume ?? 1));
    return {
        id: session.id,
        // the master's jti is a revocation handle, not something to hand to other devices verbatim
        devices: [{ id: `unity-${session.id.slice(0, 8)}`, name: session.masterLabel, type: deviceType(session.masterLabel), volume }],
        isPlaying: !!state.isPlaying,
        currentTrackIndex: index,
        queueCount: queue.length,
        elapsedTime: Math.max(0, state.currentTime ?? 0),
        timestamp: new Date().toISOString(),
        currentTrack: track ? {
            id: track.id ?? "",
            title: track.title ?? "",
            artist: track.artistName ?? "",
            album: track.album ?? null,
            duration: track.duration ?? state.duration ?? 0,
            artworkURL: publicCoverUrl(track.coverArt)
        } : undefined
    };
}

// only an absolute, publicly fetchable cover goes to Apple: the client holds the `/api/v1/art/..` spelling
// (behind Nafyn's auth), which maps back to the archive URL it came from. A custom upload has no public form.
function publicCoverUrl(coverArt: string | null | undefined): string | null {
    if (!coverArt) return null;
    const url = toArchiveCoverUrl(coverArt);
    return /^https:\/\//.test(url) ? url : null;
}

function nowPlayingNotification(event: "start" | "update" | "end", attributes: NowPlayingAttributes): Notification {
    const notif = baseNotification("nowplaying", ".push-type.nowplaying", 10);
    notif.aps.event = event;
    notif.aps.timestamp = unixSeconds();
    notif.aps.attributes = attributes;
    return notif;
}

function nowPlayingMessage(event: "start" | "update" | "end", attributes: NowPlayingAttributes): PushMessage {
    return { apns: () => nowPlayingNotification(event, attributes), fcm: () => fcmNowPlayingMessage(event, attributes) };
}

async function unityEnabledFor(userId: string, session: NowPlayingSession): Promise<boolean> {
    if (process.env.NAFYN_UNITY_ENABLED === "false") return false;
    const cached = session.unityEnabled;
    if (cached && Date.now() - cached.checkedAt < UNITY_SETTING_TTL_MS) return cached.value;
    const value = (await getUnitySettings(userId).catch(() => ({ enabled: true }))).enabled;
    session.unityEnabled = { value, checkedAt: Date.now() };
    return value;
}

// per-user serial queue: state arrives every second and handling one can await the database, so two
// overlapping calls could otherwise both decide to `start` the same device
const queues = new Map<string, Promise<void>>();

// The newest state still waiting for its turn, per user. A state holds the whole queue and one arrives every second:
// while a push or the database is slow, a newer one takes the waiting one's place instead of lining up behind it.
interface PendingState { masterSessionId: string, masterLabel: string, state: UnityPlayerState }
const pendingStates = new Map<string, PendingState>();

function enqueue(userId: string, work: () => Promise<void>): Promise<void> {
    const next = (queues.get(userId) ?? Promise.resolve())
        .then(work)
        .catch((err) => console.error("[apn] now playing:", err))
        .finally(() => {
            if (queues.get(userId) === next) queues.delete(userId);
        });
    queues.set(userId, next);
    return next;
}

/**
 * Called with every state the Unity master broadcasts (server/utils/unityRegistry.ts). Cheap on the hot path:
 * nothing touches the database unless the state changed in a way a remote session would show.
 */
export function nowPlayingOnState(userId: string, masterSessionId: string, masterLabel: string, rawState: unknown): Promise<void> {
    if (!pushEnabled() || !rawState || typeof rawState !== "object") return Promise.resolve();
    const pending: PendingState = { masterSessionId, masterLabel, state: rawState as UnityPlayerState };
    if (pendingStates.has(userId)) {
        pendingStates.set(userId, pending);
        return queues.get(userId) ?? Promise.resolve();
    }
    pendingStates.set(userId, pending);
    return enqueue(userId, async () => {
        const next = pendingStates.get(userId);
        if (!next) return;
        pendingStates.delete(userId);
        await handleState(userId, next.masterSessionId, next.masterLabel, next.state);
    });
}

async function handleState(userId: string, masterSessionId: string, masterLabel: string, state: UnityPlayerState): Promise<void> {

    let session = nowPlaying.get(userId);
    if (session && session.masterSessionId !== masterSessionId) {
        await endSession(userId);
        session = undefined;
    }

    const track = state.queue?.[state.currentIndex ?? 0];
    if (!session) {
        if (!track) return; // nothing loaded, nothing to show
        session = { id: randomUUID(), masterSessionId, masterLabel, startedSessions: new Set(), last: null, unityEnabled: null };
        nowPlaying.set(userId, session);
    }

    const now = Date.now();
    const elapsed = state.currentTime ?? 0;
    const next = {
        trackId: track?.id ?? null,
        isPlaying: !!state.isPlaying,
        queueCount: state.queue?.length ?? 0,
        volume: state.muted ? 0 : Math.round((state.volume ?? 1) * 100) / 100,
        elapsed,
        at: now
    };

    const last = session.last;
    const expectedElapsed = last ? last.elapsed + (last.isPlaying ? (now - last.at) / 1000 : 0) : 0;
    const changed = !last
        || last.trackId !== next.trackId
        || last.isPlaying !== next.isPlaying
        || last.queueCount !== next.queueCount
        || last.volume !== next.volume
        || Math.abs(expectedElapsed - elapsed) > SEEK_TOLERANCE_S;

    if (!changed) {
        // keep the extrapolation anchor fresh, so a long track doesn't slowly drift into a false "seek"
        session.last = next;
        return;
    }
    session.last = next;

    if (!await unityEnabledFor(userId, session)) return;
    const attributes = buildAttributes(session, state);

    // devices that haven't been started yet (first change, or registered since) get a `start`...
    const startTargets = (await deviceTargets([userId], "nowplaying-start", undefined, masterSessionId))
        .filter((t) => !session.startedSessions.has(t.sessionId));
    if (startTargets.length > 0) {
        for (const t of startTargets) session.startedSessions.add(t.sessionId);
        await recordAndroidActivities(userId, startTargets, "nowplaying", session.id);
        await send(startTargets, nowPlayingMessage("start", attributes), "now playing start");
    }

    // ...and every session that already reported its update token gets the `update` (an Android device that
    // was just started is recorded above already, and doesn't need the same state twice)
    const justStarted = new Set(startTargets.map((t) => t.token));
    const updateTargets = (await activityTargets("nowplaying", session.id)).filter((t) => !justStarted.has(t.token));
    await send(updateTargets, nowPlayingMessage("update", attributes), "now playing update");
}

/** Ends the user's remote session everywhere (master gone, master changed, account erased). */
export function nowPlayingEnd(userId: string): Promise<void> {
    // what was still waiting describes the session that ends here
    pendingStates.delete(userId);
    if (!nowPlaying.has(userId) && !queues.has(userId)) return Promise.resolve();
    return enqueue(userId, () => endSession(userId));
}

async function endSession(userId: string): Promise<void> {
    const session = nowPlaying.get(userId);
    if (!session) return;
    nowPlaying.delete(userId);
    if (!pushEnabled()) return;

    const targets = await activityTargets("nowplaying", session.id);
    await send(targets, nowPlayingMessage("end", { id: session.id }), "now playing end");
    await deleteActivityTokens("nowplaying", session.id);
}

/** the user's current remote session id, so POST /api/v1/user/activities can check a `nowplaying` refId */
export function currentNowPlayingSessionId(userId: string): string | null {
    return nowPlaying.get(userId)?.id ?? null;
}
