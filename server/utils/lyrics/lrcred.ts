// ---------------------------------------------------------------------------
// lrc.red client (https://lrc.red/api) - free for anyone, on two conditions (https://lrc.red/api#rules):
//
//   1. "Say who you are": a User-Agent naming the app, with a link and an email address to reach whoever runs
//      it. The address is the instance operator's (`NAFYN_LRCRED_CONTACT`, else `NAFYN_PRIVACY_CONTACT` when
//      that is an email address) - never anything about a user. Without one the provider stays off rather than
//      call lrc.red anonymously (envCheck says so).
//   2. "Credit lrc.red": every answer carries a credit linking back to the song's lrc.red page, shown with the
//      lyrics by every client (the same `credit` Unison's licence asks for).
//
// Endpoints: `GET /s/{ISRC}.json` (metadata, `sync`, `page`, file links), `GET /s/{ISRC}.ttml` (Apple-style
// TTML, line or word timing) and `GET /search.json?q=` (`hits[]`: isrc, title, artist, album, duration). By
// ISRC when the track has one, else by title + artist, always checked again here (title, artist, length).
// Pure apart from `fetch`: no Nitro auto-imports, so tests/lyrics/ run it under `bun test`.
// ---------------------------------------------------------------------------

import { parseTtml, type ParsedLyrics } from "./parse";
import { LYRICS_DURATION_TOLERANCE_SECONDS, lyricsFitDuration, sameTrackByName, type TrackLookup } from "./match";
import type { LyricsCredit } from "./unison";

const LRCRED_BASE_URL = "https://lrc.red";
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;

/** `GET /s/{ISRC}.json` */
export interface LrcRedTrack {
	isrc?: string;
	title?: string;
	artist?: string;
	album?: string;
	duration?: number;
	songwriters?: string[];
	language?: string;
	/** `word` / `line` when timed; anything else (or nothing) is plain text */
	sync?: string | null;
	lines?: number;
	page?: string;
	files?: { ttml?: string; lrc?: string };
}

/** one `hits[]` entry of `GET /search.json` */
export interface LrcRedHit {
	isrc?: string;
	title?: string;
	artist?: string;
	album?: string;
	duration?: number;
	/** the timing was made by a model rather than by a person */
	byModel?: boolean;
}

export interface LrcRedResult extends ParsedLyrics {
	credit: LyricsCredit;
}

/** The operator's address for lrc.red's first condition, or null when none was configured. */
export function lrcRedContact(env: Record<string, string | undefined> = process.env): string | null {
	for (const value of [env.NAFYN_LRCRED_CONTACT, env.NAFYN_PRIVACY_CONTACT]) {
		const address = value?.trim().replace(/^mailto:/i, "");
		if (address && EMAIL_RE.test(address)) return address;
	}
	return null;
}

/** `Nafyn/<version> (<link>; <email>)`, the shape lrc.red's documentation asks for. */
export function lrcRedUserAgent(contact: string, version: string, link: string): string {
	return `Nafyn/${version} (${link}; ${contact})`;
}

function normalizeIsrc(isrc: string | undefined): string | null {
	const value = isrc?.replace(/-/g, "").toUpperCase();
	return value && ISRC_RE.test(value) ? value : null;
}

const isTimed = (sync: string | null | undefined) => sync === "word" || sync === "line" || sync === "syllable";

/**
 * The search hit for exactly this song: same title and artist, length within the tolerance (a hit or a lookup
 * without a length is refused - "the best match" can be any recording of that title). A person's timing is
 * preferred to a model's when both match.
 */
export function pickLrcRedHit(lookup: TrackLookup, hits: readonly LrcRedHit[]): LrcRedHit | null {
	if (!lookup.duration || lookup.duration <= 0) return null;
	const matching = hits.filter((hit) =>
		normalizeIsrc(hit.isrc)
		&& typeof hit.duration === "number"
		&& Math.abs(hit.duration - lookup.duration!) <= LYRICS_DURATION_TOLERANCE_SECONDS
		&& sameTrackByName(lookup, { song: hit.title, artist: hit.artist }));
	return matching.find((hit) => !hit.byModel) ?? matching[0] ?? null;
}

/** The track entry agrees with what was asked: by ISRC only its length is checked, by search its names too. */
export function lrcRedTrackFits(lookup: TrackLookup, track: LrcRedTrack, byIsrc: boolean): boolean {
	if (!isTimed(track.sync)) return false;
	if (!byIsrc && !sameTrackByName(lookup, { song: track.title, artist: track.artist })) return false;
	if (lookup.duration && typeof track.duration === "number" && Math.abs(track.duration - lookup.duration) > LYRICS_DURATION_TOLERANCE_SECONDS) return false;
	return true;
}

export function lrcRedCredit(isrc: string, track: Pick<LrcRedTrack, "page">): LyricsCredit {
	const page = track.page && track.page.startsWith(`${LRCRED_BASE_URL}/`) ? track.page : `${LRCRED_BASE_URL}/s/${isrc}`;
	return { text: "Lyrics from lrc.red", url: page, submitter: null };
}

export interface LrcRedOptions {
	userAgent: string;
	fetch?: typeof fetch;
}

async function get(path: string, options: LrcRedOptions, accept: string): Promise<Response | null> {
	const response = await (options.fetch ?? fetch)(`${LRCRED_BASE_URL}${path}`, {
		method: "GET",
		headers: { "User-Agent": options.userAgent, Accept: accept },
		cache: "no-store",
		signal: AbortSignal.timeout(8_000),
	});
	// 404 = nothing for this ISRC; 429 = over the rate limit
	return response.ok ? response : null;
}

async function getJson<T>(path: string, options: LrcRedOptions): Promise<T | null> {
	const response = await get(path, options, "application/json");
	if (!response) return null;
	return await response.json().catch(() => null) as T | null;
}

/** Timed lyrics from lrc.red for exactly this song, with the credit to show, or `null`. */
export async function fetchLrcRed(lookup: TrackLookup, options: LrcRedOptions): Promise<LrcRedResult | null> {
	try {
		let isrc = normalizeIsrc(lookup.isrc);
		let track = isrc ? await getJson<LrcRedTrack>(`/s/${isrc}.json`, options) : null;
		let byIsrc = !!track;

		if (!track) {
			const query = `${lookup.trackName} ${lookup.artistName}`.trim();
			const found = await getJson<{ hits?: LrcRedHit[] }>(`/search.json?q=${encodeURIComponent(query)}`, options);
			const hit = pickLrcRedHit(lookup, Array.isArray(found?.hits) ? found.hits : []);
			if (!hit) return null;
			isrc = normalizeIsrc(hit.isrc)!;
			track = await getJson<LrcRedTrack>(`/s/${isrc}.json`, options);
			byIsrc = false;
		}
		if (!track || !isrc || !lrcRedTrackFits(lookup, track, byIsrc)) return null;

		const response = await get(`/s/${isrc}.ttml`, options, "application/ttml+xml");
		if (!response) return null;
		const parsed = parseTtml(await response.text(), lookup.duration ? lookup.duration * 1000 : undefined);
		if (!parsed || !lyricsFitDuration(parsed.lyrics, lookup.duration)) return null;

		const songwriters = parsed.songwriters.length > 0 ? parsed.songwriters : (track.songwriters ?? []).filter((name) => typeof name === "string");
		return { ...parsed, songwriters, credit: lrcRedCredit(isrc, track) };
	} catch (e) {
		console.error("[lrc.red] fetch failed:", e);
		return null;
	}
}
