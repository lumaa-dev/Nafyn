// Discord Rich Presence, server side: a user connects their Discord account once (/api/v1/user/discord/*), and the
// song they are playing is shown on it as "Listening to ...", without a Discord client anywhere near Nafyn.
//
// What is playing comes from Nafyn Unity (utils/unityRegistry.ts): one device per account is the master, whichever app
// it is, and it reports its state about once a second. One master means one presence, always of what is really heard.
// So nothing shows for a device that has Unity off, nor for Subsonic apps, which Unity doesn't know.
//
// Shown only while the song plays (a pause takes it away) and the user's listening history is on. Fire-and-forget like
// notifications.ts: Discord never slows down or fails playback. In memory per process, like Unity itself.
import { getUsersDb, withTransaction } from "./db";
import { isHistoryEnabled } from "./insightsSettings";
import { findPlayableEntry, getMediaId } from "./library";
import {
    DiscordApiError, DiscordClient, discordApp, HEADLESS_SESSION_TTL_MS, isDiscordDisplay, isSamePlaying,
    listeningActivity, playingFromState, type DiscordDisplay, type DiscordTokens, type Playing
} from "../utils/discordApi";
import { openSecret, sealSecret } from "../utils/secretBox";

// changes come in bursts (skipping through a queue, one device taking over from another): only the last one is sent
const SETTLE_MS = 1500;
const MIN_CALL_GAP_MS = 4000;
// well before the 20 minutes after which Discord drops a session nobody updates
const KEEP_ALIVE_MS = 15 * 60 * 1000;
const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const REFRESH_AHEAD_MS = 60_000;

const SECRET_PURPOSE = "discord";

interface DiscordRow {
    userId: string,
    discordUserId: string,
    username: string,
    accessToken: string,
    refreshToken: string,
    expiresAt: number,
    display: string,
    sessionToken: string | null,
    sessionAt: number,
    createdAt: number
}

/** a user_discord row with its secrets readable: never leaves this file */
interface Account extends Omit<DiscordRow, "display"> {
    display: DiscordDisplay
}

interface Presence {
    playing: Playing | null,
    /** a session of this process is on the user's account */
    shown: boolean,
    timer: NodeJS.Timeout | null,
    /** no call to Discord before that */
    notBefore: number,
    failures: number
}

/** The user took the authorization back on Discord's side. */
class DiscordAccountGoneError extends Error {}

function getClient(): DiscordClient | null {
    const app = discordApp();
    return app && new DiscordClient(app);
}

// -- account --------------------------------------------------------------------------------------------------------

let warnedUnreadable = false;

function openRow(row: DiscordRow | undefined): Account | null {
    if (!row) return null;
    try {
        return {
            ...row,
            expiresAt: Number(row.expiresAt),
            sessionAt: Number(row.sessionAt),
            createdAt: Number(row.createdAt),
            display: isDiscordDisplay(row.display) ? row.display : "track",
            accessToken: openSecret(SECRET_PURPOSE, row.accessToken, row.userId),
            refreshToken: openSecret(SECRET_PURPOSE, row.refreshToken, row.userId),
            sessionToken: row.sessionToken ? openSecret(SECRET_PURPOSE, row.sessionToken, row.userId) : null
        };
    } catch {
        // as good as not connected: connecting again replaces the row
        if (!warnedUnreadable) console.error("[discord] stored Discord accounts can't be read: JWT_SECRET has changed since they were connected, they have to be connected again");
        warnedUnreadable = true;
        return null;
    }
}

async function getAccount(userId: string): Promise<Account | null> {
    return openRow(await getUsersDb().prepare(`SELECT * FROM user_discord WHERE userId = ?`).get<DiscordRow>(userId));
}

async function deleteRow(userId: string): Promise<boolean> {
    return (await getUsersDb().prepare(`DELETE FROM user_discord WHERE userId = ?`).run(userId)).changes > 0;
}

async function saveTokens(account: Account, tokens: DiscordTokens): Promise<void> {
    Object.assign(account, tokens);
    await getUsersDb().prepare(`UPDATE user_discord SET accessToken = ?, refreshToken = ?, expiresAt = ? WHERE userId = ? AND discordUserId = ?`).run(
        sealSecret(SECRET_PURPOSE, tokens.accessToken, account.userId),
        sealSecret(SECRET_PURPOSE, tokens.refreshToken, account.userId),
        tokens.expiresAt, account.userId, account.discordUserId
    );
}

async function saveSession(account: Account, sessionToken: string | null): Promise<void> {
    account.sessionToken = sessionToken;
    account.sessionAt = sessionToken ? Date.now() : 0;
    await getUsersDb().prepare(`UPDATE user_discord SET sessionToken = ?, sessionAt = ? WHERE userId = ? AND discordUserId = ?`).run(
        sessionToken && sealSecret(SECRET_PURPOSE, sessionToken, account.userId),
        account.sessionAt, account.userId, account.discordUserId
    );
}

/** what the settings screens and the export show: never a token */
export async function getDiscordAccount(userId: string): Promise<{ username: string, display: DiscordDisplay, createdAt: number } | null> {
    const account = await getAccount(userId);
    return account && { username: account.username, display: account.display, createdAt: account.createdAt };
}

export async function setDiscordDisplay(userId: string, display: DiscordDisplay): Promise<void> {
    await getUsersDb().prepare(`UPDATE user_discord SET display = ? WHERE userId = ?`).run(display, userId);
    refreshDiscordPresence(userId);
}

/** Where Discord asks the user for the authorization; null when the instance has no Discord app. */
export function discordAuthorizeUrl(redirectUri: string, state: string): string | null {
    return getClient()?.authorizeUrl(redirectUri, state) ?? null;
}

/**
 * Ends the authorization the user just gave (`code`) by storing the account. A Discord account shows one presence, so
 * one that was connected to another Nafyn account moves here. Throws a DiscordApiError when Discord refuses the code.
 */
export async function connectDiscord(userId: string, code: string, redirectUri: string): Promise<void> {
    const client = getClient();
    if (!client) throw new Error("no Discord app is configured");
    const tokens = await client.exchangeCode(code, redirectUri);
    const user = await client.currentUser(tokens.accessToken);

    await locked(userId, async () => {
        const previous = await getAccount(userId);
        // not for the same Discord user again: revoking ends every token of theirs, the new ones too
        if (previous && previous.discordUserId !== user.id) await endAuthorization(client, previous);
        // what is still shown on that Discord account is updated, or taken away, by the sync below
        const held = openRow(await getUsersDb().prepare(`SELECT * FROM user_discord WHERE discordUserId = ?`).get<DiscordRow>(user.id));

        await withTransaction(async (conn) => {
            await conn.execute(`DELETE FROM user_discord WHERE userId = ? OR discordUserId = ?`, [userId, user.id]);
            await conn.execute(`
                INSERT INTO user_discord (userId, discordUserId, username, accessToken, refreshToken, expiresAt, display, sessionToken, sessionAt, createdAt)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                userId, user.id, user.username,
                sealSecret(SECRET_PURPOSE, tokens.accessToken, userId),
                sealSecret(SECRET_PURPOSE, tokens.refreshToken, userId),
                tokens.expiresAt, previous?.display ?? "track",
                held?.sessionToken ? sealSecret(SECRET_PURPOSE, held.sessionToken, userId) : null,
                held?.sessionToken ? held.sessionAt : 0,
                Date.now()
            ]);
        });
    });
    requestSync(userId, 0);
}

/** Disconnects: takes the presence away, gives the authorization back to Discord, forgets the account. Also the erasure helper. */
export async function disconnectDiscord(userId: string): Promise<boolean> {
    return locked(userId, async () => {
        const account = await getAccount(userId);
        const removed = await deleteRow(userId);
        const client = getClient();
        if (client && account) await endAuthorization(client, account);
        const presence = presences.get(userId);
        if (presence) presence.shown = false;
        return removed;
    });
}

// best effort: Discord drops the session by itself, and an authorization nobody holds a token of does nothing
async function endAuthorization(client: DiscordClient, account: Account): Promise<void> {
    try {
        if (account.sessionToken) await authorized(client, account, (accessToken) => client.deleteSession(accessToken, account.sessionToken!));
    } catch {
        // revoking below ends what the session relied on
    }
    await client.revoke(account.refreshToken).catch((error) => console.error("[discord] revoking an authorization failed:", messageOf(error)));
}

// -- presence -------------------------------------------------------------------------------------------------------

const presences = new Map<string, Presence>();
let stopping = false;
// everything touching one account's row or session runs one after the other: a sync that overlaps another one (or a
// disconnect) would leave a second session behind that nobody holds the token of
const locks = new Map<string, Promise<unknown>>();

function locked<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const run = (locks.get(userId) ?? Promise.resolve()).then(work);
    const settled = run.catch(() => {}).then(() => {
        if (locks.get(userId) === settled) locks.delete(userId);
    });
    locks.set(userId, settled);
    return run;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The Unity master reported its state (about once a second). */
export function discordOnState(userId: string, state: unknown): void {
    if (stopping || !discordApp()) return;
    setPlaying(userId, playingFromState(state, Date.now()));
}

/** No device of the account is playing any more. */
export function discordOnEnd(userId: string): void {
    setPlaying(userId, null);
}

function setPlaying(userId: string, playing: Playing | null): void {
    const presence = presences.get(userId);
    // compared with what was sent, not with the last report: a clock drifting slowly is caught up with too
    if (isSamePlaying(presence?.playing ?? null, playing)) return;
    if (presence) presence.playing = playing;
    else presences.set(userId, { playing, shown: false, timer: null, notBefore: 0, failures: 0 });
    requestSync(userId, SETTLE_MS);
}

/** Something else than the song changed: the display, or the listening history. */
export function refreshDiscordPresence(userId: string): void {
    if (presences.has(userId)) requestSync(userId, 0);
}

function requestSync(userId: string, delayMs: number): void {
    if (stopping) return;
    let presence = presences.get(userId);
    if (!presence) {
        presence = { playing: null, shown: false, timer: null, notBefore: 0, failures: 0 };
        presences.set(userId, presence);
    }
    if (presence.timer) clearTimeout(presence.timer);
    presence.timer = setTimeout(() => {
        presence.timer = null;
        void locked(userId, () => sync(userId, presence));
    }, Math.max(delayMs, presence.notBefore - Date.now()));
    presence.timer.unref?.();
}

/** Makes Discord show what is playing, or nothing. Never throws: a failure tries again later. */
async function sync(userId: string, presence: Presence): Promise<void> {
    let nextSyncIn: number | null = null;
    try {
        const client = getClient();
        const account = client && await getAccount(userId);
        presence.shown = false;
        if (client && account) {
            const activity = await activityOf(account, presence.playing, client.clientId);
            if (activity) {
                await show(client, account, activity);
                presence.shown = true;
                nextSyncIn = KEEP_ALIVE_MS;
            } else {
                await hide(client, account);
            }
        }
        presence.failures = 0;
        presence.notBefore = Date.now() + MIN_CALL_GAP_MS;
    } catch (error) {
        if (error instanceof DiscordAccountGoneError) {
            console.log(`[discord] user ${userId} removed Nafyn from their Discord account, disconnecting it`);
            await deleteRow(userId).catch(() => {});
        } else {
            const backoff = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(presence.failures, 10));
            nextSyncIn = Math.max(backoff, error instanceof DiscordApiError ? error.retryAfterMs ?? 0 : 0);
            presence.failures += 1;
            presence.notBefore = Date.now() + nextSyncIn;
            // a rate limit, or Discord loading the app, is part of the job
            if (!(error instanceof DiscordApiError && error.retryAfterMs !== null)) console.error(`[discord] updating the presence of user ${userId} failed:`, messageOf(error));
        }
    }
    // a change that came in meanwhile has its own sync waiting
    if (presence.timer) return;
    if (nextSyncIn !== null) requestSync(userId, nextSyncIn);
    // kept while a song plays, even with no account: it is what stops every report from asking the database again
    else if (!presence.playing && presences.get(userId) === presence) presences.delete(userId);
}

async function activityOf(account: Account, playing: Playing | null, clientId: string): Promise<Record<string, unknown> | null> {
    if (!playing || !await isHistoryEnabled(account.userId)) return null;
    // SECURITY: the id is whatever the user's own client sent, and the answer is shown in public
    if (!await findPlayableEntry(account.userId, playing.mediaId)) return null;
    const media = await getMediaId(playing.mediaId);
    if (!media) return null;
    return listeningActivity({
        title: media.title,
        artist: media.artistName,
        album: media.album ?? null,
        coverArt: media.coverArt ?? null,
        startedAt: playing.startedAt,
        durationMs: playing.durationMs || Math.round((media.duration ?? 0) * 1000)
    }, account.display, clientId);
}

function hasLiveSession(account: Account): boolean {
    return account.sessionToken !== null && Date.now() - account.sessionAt < HEADLESS_SESSION_TTL_MS;
}

async function show(client: DiscordClient, account: Account, activity: Record<string, unknown>): Promise<void> {
    const put = (sessionToken: string | null) => authorized(client, account, (accessToken) => client.putSession(accessToken, activity, sessionToken));
    let sessionToken: string;
    try {
        sessionToken = await put(hasLiveSession(account) ? account.sessionToken : null);
    } catch (error) {
        // Discord no longer knows the session: start another
        if (!hasLiveSession(account) || !isSessionGone(error)) throw error;
        await saveSession(account, null);
        sessionToken = await put(null);
    }
    await saveSession(account, sessionToken);
}

async function hide(client: DiscordClient, account: Account): Promise<void> {
    if (!account.sessionToken) return;
    if (hasLiveSession(account)) {
        try {
            await authorized(client, account, (accessToken) => client.deleteSession(accessToken, account.sessionToken!));
        } catch (error) {
            if (!isSessionGone(error)) throw error;
        }
    }
    await saveSession(account, null);
}

function isSessionGone(error: unknown): boolean {
    return error instanceof DiscordApiError && (error.status === 400 || error.status === 404);
}

/** Runs `call` with an access token that works, refreshing it when it expired or Discord says it did. */
async function authorized<T>(client: DiscordClient, account: Account, call: (accessToken: string) => Promise<T>): Promise<T> {
    if (account.expiresAt - REFRESH_AHEAD_MS <= Date.now()) await refreshTokens(client, account);
    try {
        return await call(account.accessToken);
    } catch (error) {
        if (!(error instanceof DiscordApiError) || error.status !== 401) throw error;
    }
    await refreshTokens(client, account);
    try {
        return await call(account.accessToken);
    } catch (error) {
        if (error instanceof DiscordApiError && error.status === 401) throw new DiscordAccountGoneError();
        throw error;
    }
}

async function refreshTokens(client: DiscordClient, account: Account): Promise<void> {
    let tokens: DiscordTokens;
    try {
        tokens = await client.refresh(account.refreshToken);
    } catch (error) {
        // anything else (say, a wrong DISCORD_CLIENT_SECRET: 401 "invalid_client") is not the user's doing
        if (error instanceof DiscordApiError && error.isGrantGone) throw new DiscordAccountGoneError();
        throw error;
    }
    await saveTokens(account, tokens);
}

// -- the server's own life ------------------------------------------------------------------------------------------

/** Takes away what a server that stopped without a word left on people's accounts. */
export async function clearLeftoverPresences(): Promise<void> {
    if (!discordApp()) return;
    const rows = await getUsersDb().prepare(`SELECT userId FROM user_discord WHERE sessionToken IS NOT NULL`).all<{ userId: string }>();
    for (const { userId } of rows) {
        // somebody already playing again gets the old session updated instead
        if (!presences.get(userId)?.shown) requestSync(userId, 0);
    }
}

/** The server stops: nobody would take these presences away for up to 20 minutes. */
export async function hideAllPresences(): Promise<void> {
    stopping = true;
    const shown = [...presences].filter(([, presence]) => presence.shown);
    for (const presence of presences.values()) {
        if (presence.timer) clearTimeout(presence.timer);
        presence.timer = null;
    }
    presences.clear();
    await Promise.allSettled(shown.map(([userId]) => locked(userId, async () => {
        const client = getClient();
        const account = client && await getAccount(userId);
        if (client && account) await hide(client, account);
    })));
}
