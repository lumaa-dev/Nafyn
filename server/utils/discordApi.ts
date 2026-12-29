// Discord's OAuth2 and headless sessions, for Rich Presence without a Discord client on the listener's side: the
// server itself sets the activity of somebody who authorized the instance's Discord app.
// https://docs.discord.food/resources/presence#create-headless-session (community documentation: Discord documents
// neither endpoint, so they may change).
//
// Pure: no Nitro auto-imports, so `tests/playback/discordPresence.test.ts` runs under `bun test`.
import { APP_GITHUB, APP_NAME, APP_VERSION } from "./app";
import { coverArchiveUrl, parseCoverArtUrl } from "./coverUrl";

const API_URL = "https://discord.com/api/v10";
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
// The scope a headless session needs, `activities.write`, is not one an app can ask for: this one contains it (and
// more than Nafyn uses, which Discord's consent screen lists). Discord refuses it ("invalid_scope") until the app has
// the Social SDK turned on in the developer portal.
const SCOPES = "openid sdk.social_layer_presence";

/** Discord drops a headless session after 20 minutes without an update */
export const HEADLESS_SESSION_TTL_MS = 20 * 60 * 1000;

export interface DiscordApp {
    clientId: string,
    clientSecret: string
}

/** the instance's Discord app, null when none is configured (Rich Presence is then unavailable) */
export function discordApp(env: Record<string, string | undefined> = process.env): DiscordApp | null {
    const clientId = env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
}

// -- what is shown ------------------------------------------------------------------------------------------------

/** what follows "Listening to" in the user's status */
export const DISCORD_DISPLAYS = ["track", "album", "artist", "nafyn"] as const;
export type DiscordDisplay = typeof DISCORD_DISPLAYS[number];

export function isDiscordDisplay(value: unknown): value is DiscordDisplay {
    return typeof value === "string" && (DISCORD_DISPLAYS as readonly string[]).includes(value);
}

export interface Playing {
    mediaId: string,
    /** when the song would have started, had it played without a pause: moves on a seek and when a pause ends (ms) */
    startedAt: number,
    /** ms, 0 when unknown */
    durationMs: number
}

/** The song a Nafyn Unity master says it is playing right now, null when it is paused or has nothing loaded. */
export function playingFromState(raw: unknown, now: number): Playing | null {
    if (!raw || typeof raw !== "object") return null;
    const state = raw as { queue?: unknown, currentIndex?: unknown, isPlaying?: unknown, currentTime?: unknown, duration?: unknown };
    if (state.isPlaying !== true || !Array.isArray(state.queue) || typeof state.currentIndex !== "number") return null;
    const track = state.queue[state.currentIndex] as { id?: unknown, duration?: unknown } | null | undefined;
    if (typeof track?.id !== "string" || !track.id) return null;

    const seconds = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    return {
        mediaId: track.id,
        startedAt: Math.round(now - seconds(state.currentTime) * 1000),
        durationMs: Math.round((seconds(state.duration) || seconds(track.duration)) * 1000)
    };
}

// a master reports about once a second and its clock is only roughly ours
const SEEK_TOLERANCE_MS = 3000;

/** nothing Discord shows differs between the two */
export function isSamePlaying(a: Playing | null, b: Playing | null): boolean {
    if (!a || !b) return a === b;
    return a.mediaId === b.mediaId && Math.abs(a.startedAt - b.startedAt) <= SEEK_TOLERANCE_MS;
}

export interface PresenceTrack {
    title: string,
    artist: string,
    album: string | null,
    coverArt: string | null,
    startedAt: number,
    durationMs: number
}

const LISTENING = 2;
// status_display_type: the field that follows "Listening to"
const SHOW_NAME = 0;
const SHOW_STATE = 1;
const SHOW_DETAILS = 2;

const MAX_TEXT = 128;

// 2 to 128 characters: a shorter text is refused ("U", "7"...), so it is filled up with a character nobody sees
function presenceText(value: string | null): string | undefined {
    const characters = [...(value ?? "").trim()];
    if (characters.length === 0) return undefined;
    if (characters.length === 1) return `${characters[0]}\u200b`;
    return characters.length > MAX_TEXT ? `${characters.slice(0, MAX_TEXT - 1).join("")}…` : characters.join("");
}

/** The activity of one song. All of title, artist and album are on it whatever `display` puts in the status. */
export function listeningActivity(track: PresenceTrack, display: DiscordDisplay, clientId: string): Record<string, unknown> {
    const title = presenceText(track.title);
    const artist = presenceText(track.artist);
    const album = presenceText(track.album);
    // only the name, `state` and `details` can be in the status: the album trades places with the artist for it
    const albumInStatus = display === "album" && album !== undefined;
    const cover = track.coverArt ? parseCoverArtUrl(track.coverArt) : null;

    let show = SHOW_DETAILS;
    if (display === "nafyn") show = SHOW_NAME;
    else if (albumInStatus || (display === "artist" && artist)) show = SHOW_STATE;

    return {
        application_id: clientId,
        platform: "desktop",
        type: LISTENING,
        name: APP_NAME,
        status_display_type: show,
        details: title,
        state: albumInStatus ? album : artist,
        timestamps: track.durationMs > 0
            ? { start: track.startedAt, end: track.startedAt + track.durationMs }
            : { start: track.startedAt },
        assets: {
            // Discord fetches the picture itself, so only the archive's public address will do (never an uploaded cover)
            large_image: cover ? coverArchiveUrl(cover.kind, cover.id, 500) : undefined,
            large_text: albumInStatus ? artist : album
        }
    };
}

// -- calls --------------------------------------------------------------------------------------------------------

export class DiscordApiError extends Error {
    constructor(
        readonly status: number,
        /** `error` of an OAuth2 answer ("invalid_grant"...) */
        readonly code: string | null,
        /** how long Discord asks to wait before the next call */
        readonly retryAfterMs: number | null,
        message: string
    ) {
        super(message);
        this.name = "DiscordApiError";
    }

    /** the refresh token is no good any more: the user removed the app from their Discord account */
    get isGrantGone(): boolean {
        return this.code === "invalid_grant";
    }
}

export interface DiscordTokens {
    accessToken: string,
    refreshToken: string,
    /** epoch ms */
    expiresAt: number
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface Call {
    path: string,
    accessToken?: string,
    json?: unknown,
    form?: Record<string, string>
}

export class DiscordClient {
    constructor(private readonly app: DiscordApp, private readonly doFetch: FetchLike = fetch) {}

    get clientId(): string {
        return this.app.clientId;
    }

    authorizeUrl(redirectUri: string, state: string): string {
        return `${AUTHORIZE_URL}?${new URLSearchParams({
            response_type: "code",
            client_id: this.app.clientId,
            scope: SCOPES,
            redirect_uri: redirectUri,
            state
        })}`;
    }

    async exchangeCode(code: string, redirectUri: string): Promise<DiscordTokens> {
        return this.token({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
    }

    async refresh(refreshToken: string): Promise<DiscordTokens> {
        return this.token({ grant_type: "refresh_token", refresh_token: refreshToken }, refreshToken);
    }

    /** Ends the authorization: every token this app holds for that Discord user stops working. */
    async revoke(token: string): Promise<void> {
        await this.call({ path: "/oauth2/token/revoke", form: { token } });
    }

    async currentUser(accessToken: string): Promise<{ id: string, username: string }> {
        const user = await this.call({ path: "/users/@me", accessToken }) as { id?: unknown, username?: unknown } | null;
        if (typeof user?.id !== "string" || typeof user.username !== "string") throw new DiscordApiError(200, null, null, "Discord answered without a user");
        return { id: user.id, username: user.username };
    }

    /** Shows `activity`, in the session `sessionToken` stands for when there is one. Returns the session's token. */
    async putSession(accessToken: string, activity: Record<string, unknown>, sessionToken: string | null): Promise<string> {
        const answer = await this.call({
            path: "/users/@me/headless-sessions",
            accessToken,
            json: { activities: [activity], ...(sessionToken ? { token: sessionToken } : {}) }
        }) as { token?: unknown } | null;
        const token = typeof answer?.token === "string" && answer.token ? answer.token : sessionToken;
        if (!token) throw new DiscordApiError(200, null, null, "Discord answered without a session token");
        return token;
    }

    async deleteSession(accessToken: string, sessionToken: string): Promise<void> {
        await this.call({ path: "/users/@me/headless-sessions/delete", accessToken, json: { token: sessionToken } });
    }

    private async token(form: Record<string, string>, previousRefreshToken?: string): Promise<DiscordTokens> {
        const answer = await this.call({ path: "/oauth2/token", form }) as { access_token?: unknown, refresh_token?: unknown, expires_in?: unknown } | null;
        const refreshToken = typeof answer?.refresh_token === "string" ? answer.refresh_token : previousRefreshToken;
        if (typeof answer?.access_token !== "string" || !refreshToken || typeof answer.expires_in !== "number") {
            throw new DiscordApiError(200, null, null, "Discord answered without tokens");
        }
        return { accessToken: answer.access_token, refreshToken, expiresAt: Date.now() + answer.expires_in * 1000 };
    }

    private async call({ path, accessToken, json, form }: Call): Promise<unknown> {
        const headers: Record<string, string> = {
            Accept: "application/json",
            "User-Agent": `DiscordBot (${APP_GITHUB}, ${APP_VERSION})`
        };
        if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
        if (json !== undefined) headers["Content-Type"] = "application/json";
        if (form) {
            headers["Content-Type"] = "application/x-www-form-urlencoded";
            headers.Authorization = `Basic ${Buffer.from(`${this.app.clientId}:${this.app.clientSecret}`).toString("base64")}`;
        }

        const response = await this.doFetch(`${API_URL}${path}`, {
            method: json !== undefined || form ? "POST" : "GET",
            headers,
            body: form ? new URLSearchParams(form).toString() : json === undefined ? undefined : JSON.stringify(json),
            signal: AbortSignal.timeout(10_000),
            redirect: "error"
        });
        const answer = await response.json().catch(() => null) as { error?: unknown, message?: unknown, retry_after?: unknown } | null;

        // 202: Discord has yet to load the app, and says when to ask again
        if (response.ok && response.status !== 202) return answer;
        const seconds = Number(answer?.retry_after ?? response.headers.get("retry-after") ?? Number.NaN);
        const code = typeof answer?.error === "string" ? answer.error : null;
        const reason = code ?? (typeof answer?.message === "string" ? answer.message : null);
        throw new DiscordApiError(
            response.status,
            code,
            Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null,
            `Discord answered ${response.status}${reason ? ` (${reason})` : ""} to ${path}`
        );
    }
}
