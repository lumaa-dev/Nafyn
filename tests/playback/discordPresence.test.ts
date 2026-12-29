import { describe, expect, test } from "bun:test";
import {
    type DiscordApiError, DiscordClient, isSamePlaying, listeningActivity, playingFromState, type PresenceTrack
} from "../../server/utils/discordApi";

const RELEASE = "11111111-1111-4111-8111-111111111111";
const NOW = 1_800_000_000_000;

const track = (changes: Partial<PresenceTrack> = {}): PresenceTrack => ({
    title: "Numéro", artist: "Artist", album: "Album", coverArt: `https://coverartarchive.org/release/${RELEASE}/front-250`,
    startedAt: NOW, durationMs: 200_000, ...changes
});

/** the text Discord writes after "Listening to" */
function status(activity: Record<string, unknown>): unknown {
    return [activity.name, activity.state, activity.details][activity.status_display_type as number];
}

describe("playingFromState", () => {
    const state = { queue: [{ id: "a", duration: 100 }, { id: "b", duration: 200 }], currentIndex: 1, isPlaying: true, currentTime: 30, duration: 201.5 };

    test("reads the current song and when it started", () => {
        expect(playingFromState(state, NOW)).toEqual({ mediaId: "b", startedAt: NOW - 30_000, durationMs: 201_500 });
    });

    test("falls back to the track's own length while the player doesn't know it", () => {
        expect(playingFromState({ ...state, duration: Number.NaN }, NOW)?.durationMs).toBe(200_000);
    });

    test("is nothing when paused, stopped or not a player state", () => {
        for (const other of [{ ...state, isPlaying: false }, { ...state, queue: [] }, { ...state, currentIndex: -1 }, { ...state, queue: [null, null] }, null, "x"]) {
            expect(playingFromState(other, NOW)).toBeNull();
        }
    });
});

test("only another song, a seek or a stop is a change", () => {
    const playing = { mediaId: "a", startedAt: NOW, durationMs: 1000 };
    expect(isSamePlaying(playing, { ...playing, startedAt: NOW + 900 })).toBe(true);
    expect(isSamePlaying(null, null)).toBe(true);
    expect(isSamePlaying(playing, { ...playing, startedAt: NOW - 10_000 })).toBe(false);
    expect(isSamePlaying(playing, { ...playing, mediaId: "b" })).toBe(false);
    expect(isSamePlaying(playing, null)).toBe(false);
});

describe("listeningActivity", () => {
    test("puts the chosen text in the status, and keeps the others on the card", () => {
        for (const [display, text] of [["track", "Numéro"], ["album", "Album"], ["artist", "Artist"], ["nafyn", "Nafyn"]] as const) {
            const activity = listeningActivity(track(), display, "1");
            expect(status(activity)).toBe(text);
            expect(activity.type).toBe(2);
            const shown = [activity.details, activity.state, (activity.assets as { large_text: string }).large_text];
            expect(shown.sort()).toEqual(["Album", "Artist", "Numéro"]);
        }
    });

    test("falls back to the title for a song without an album", () => {
        expect(status(listeningActivity(track({ album: null }), "album", "1"))).toBe("Numéro");
    });

    test("only gives Discord pictures it can fetch itself", () => {
        const cover = (coverArt: string | null) => (listeningActivity(track({ coverArt }), "track", "1").assets as { large_image?: string }).large_image;
        expect(cover(`/api/v1/art/release/${RELEASE}/250`)).toBe(`https://coverartarchive.org/release/${RELEASE}/front-500`);
        expect(cover("/api/v1/library/x/cover")).toBeUndefined();
        expect(cover(null)).toBeUndefined();
    });

    test("keeps texts within 2 to 128 characters without cutting one in half", () => {
        const { details, state } = listeningActivity(track({ title: "7", artist: "🎵".repeat(200) }), "track", "1") as { details: string, state: string };
        expect([...details]).toHaveLength(2);
        expect([...state]).toHaveLength(128);
        expect(state.isWellFormed()).toBe(true);
    });

    test("gives the end only when the length is known", () => {
        expect(listeningActivity(track(), "track", "1").timestamps).toEqual({ start: NOW, end: NOW + 200_000 });
        expect(listeningActivity(track({ durationMs: 0 }), "track", "1").timestamps).toEqual({ start: NOW });
    });
});

describe("DiscordClient", () => {
    function client(status: number, body: unknown, headers: Record<string, string> = {}) {
        const calls: { url: string, init: RequestInit }[] = [];
        const discord = new DiscordClient({ clientId: "1", clientSecret: "s" }, async (url, init) => {
            calls.push({ url, init });
            return new Response(body === null ? null : JSON.stringify(body), { status, headers });
        });
        return { discord, calls };
    }

    const failure = async (work: Promise<unknown>) => await work.then(() => null, (error) => error) as DiscordApiError;

    test("updates the session it is given instead of opening a second one", async () => {
        const { discord, calls } = client(200, { activities: [], token: "next" });
        expect(await discord.putSession("access", { name: "Nafyn" }, "held")).toBe("next");
        expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ activities: [{ name: "Nafyn" }], token: "held" });
        await discord.putSession("access", {}, null);
        expect(JSON.parse(calls[1]!.init.body as string)).not.toHaveProperty("token");
    });

    test("reads an empty answer as done", async () => {
        const { discord } = client(204, null);
        await discord.deleteSession("access", "held");
    });

    test("says how long to wait, for a rate limit as for an app Discord has yet to load", async () => {
        expect((await failure(client(429, { retry_after: 1.5 }).discord.putSession("a", {}, null))).retryAfterMs).toBe(1500);
        expect((await failure(client(429, null, { "Retry-After": "3" }).discord.putSession("a", {}, null))).retryAfterMs).toBe(3000);
        expect((await failure(client(202, { retry_after: 2 }).discord.putSession("a", {}, null))).retryAfterMs).toBe(2000);
    });

    test("tells a user who took the authorization back from a wrong secret", async () => {
        expect((await failure(client(400, { error: "invalid_grant" }).discord.refresh("r"))).isGrantGone).toBe(true);
        expect((await failure(client(401, { error: "invalid_client" }).discord.refresh("r"))).isGrantGone).toBe(false);
    });
});
