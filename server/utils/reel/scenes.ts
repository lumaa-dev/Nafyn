// the highlight reel's look, built on the toolkit in ../video.
//
// The design follows the Apple Music Replay clips studied for it (.claude/video_analysis): a 9:16 card per
// highlight, 30 fps, about seven seconds - a flat colour at the top that falls to black, the headline in large
// type on it, the picture of the thing at the bottom, a small header with the brand on the left and the year on the
// right. Between cards a stack of picture bands, with one big word on one of them, rushes through vertically with
// motion blur, the bands parting at different speeds; the clips' last frames are their first ones, which is what makes
// them loop, and here it is what makes the cards join up: a card leaves into the same band stack the next one
// arrives from.
//
// Nafyn's own rules still apply (DESIGN.md): Instrument Serif for titles, the header and the wordmark, the system sans
// for the small label, text that is pure white on a colour kept at 7:1 against it (the accent of a card is its
// cover's dominant colour, darkened until white text passes AAA), 9:16 at 1080 x 1920 (see "Sharing"), and with
// "reduce motion" in mind nothing flashes - the motion is a slide, never a strobe.
import { createCanvas, type Image } from "@napi-rs/canvas";
import {
    type AudioClip, type BoundsGuard, type Composition, type Ctx, type Point, type Rect, type Scene, type TextLayout, type TextRun,
    animate, clamp01, contrastRatio, dominantColor, drawImageFitted, drawSingleLine, drawTextLayout, ensureContrast, excerptStart,
    fillVerticalGradient, layoutText, parseHex, sansFamily, toHex, track, withTransform
} from "../video";
import { type ReelLocale, copyFor, formatMinutes, formatNumber, formatPlays, monthShort, richText } from "./copy";
import type { TrackRow } from "~~/server/core/insightsReel";

export const REEL_WIDTH = 1080;
export const REEL_HEIGHT = 1920;
export const REEL_FPS = 30;

const MARGIN = 60;
/** where nothing may be cut off: the frame minus the margin */
export const REEL_SAFE_AREA: Rect = { x: MARGIN, y: MARGIN, width: REEL_WIDTH - 2 * MARGIN, height: REEL_HEIGHT - 2 * MARGIN };

const SCENE_SECONDS = 8.8;
const FINAL_SCENE_SECONDS = 10.5;
const ENTER_SECONDS = 1.2;
const EXIT_SECONDS = 1.0;
const AUDIO_OVERLAP_SECONDS = 0.5;
const EXCERPT_START_RATIO = 0.3;

const HERO: Rect = { x: 0, y: 840, width: REEL_WIDTH, height: 1080 };
const BAND_HEIGHTS = [430, 560, 520, 410];
// the bands part at different speeds: the top ones fastest, the bottom one with the card
const BAND_SPEED = [1.22, 1.14, 1.07, 1];
const WORD_BAND = 1;

// Nafyn's own colours (DESIGN.md "Colors"), for a card whose cover has no colour to take
const FALLBACK_ACCENTS = ["#e0a666", "#66e086", "#e0c666", "#e06666"];

export interface ReelAudio { path: string, durationSeconds: number }

export interface ReelEntity {
    name: string,
    image: Image | null
}

export interface ReelInput {
    year: number,
    locale: ReelLocale,
    totalMinutes: number,
    perDayMinutes: number,
    uniqueTracks: number,
    uniqueArtists: number,
    uniqueAlbums: number,
    streakDays: number,
    artist?: { name: string, minutes: number, image: Image | null, audio?: ReelAudio | null },
    album?: { title: string, artist: string, minutes: number, cover: Image | null, topTrack?: string | null, audio?: ReelAudio | null },
    track?: { title: string, artist: string, plays: number, cover: Image | null, audio?: ReelAudio | null },
    /** the top artist of each month that has listening, January = 1 */
    months?: { month: number, artist: string }[],
    /** other pictures to fill the bands with */
    pool: Image[],
    /** Fetches a random song from a match using a track row */
    randomAudio?: (match: (row: TrackRow) => boolean) => Promise<ReelAudio | null>
}

export interface ReelOptions {
    guard?: BoundsGuard
}

// ---- colour -----------------------------------------------------------------------------------------------------

/** the accent of a card: its picture's dominant colour, bent until white text on it reaches 7:1 */
export function accentFor(image: Image | null, index: number): string {
    let base = parseHex(FALLBACK_ACCENTS[index % FALLBACK_ACCENTS.length]!);
    if (image) {
        const size = 48;
        const canvas = createCanvas(size, size);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, size, size);
        const found = dominantColor({ data: ctx.getImageData(0, 0, size, size).data, width: size, height: size });
        const max = Math.max(found.r, found.g, found.b);
        const min = Math.min(found.r, found.g, found.b);
        // a grey or black cover has no colour to speak of
        if (max - min > 24 && max > 50) base = found;
    }
    const accent = ensureContrast(base, "#ffffff", 7.2);
    return toHex(accent);
}

// ---- bands ------------------------------------------------------------------------------------------------------

export interface BandSet {
    pictures: (Image | null)[],
    /** the big word on the second band */
    word: string | null,
    accent: string
}

function bandTops(): number[] {
    const tops: number[] = [];
    let y = 0;
    for (const h of BAND_HEIGHTS) { tops.push(y); y += h; }
    return tops;
}

const BAND_TOPS = bandTops();

function drawBands(ctx: Ctx, set: BandSet, offsets: number[], guard?: BoundsGuard): void {
    for (let i = 0; i < BAND_HEIGHTS.length; i++) {
        const box: Rect = { x: 0, y: BAND_TOPS[i]! + offsets[i]!, width: REEL_WIDTH, height: BAND_HEIGHTS[i]! };
        if (box.y >= REEL_HEIGHT || box.y + box.height <= 0) continue;

        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x, box.y, box.width, box.height);
        ctx.clip();
        const picture = set.pictures[i % Math.max(set.pictures.length, 1)] ?? null;
        if (picture) {
            drawImageFitted(ctx, picture, box, { mode: "cover", focus: { x: 0.5, y: 0.3 } });
        } else {
            fillVerticalGradient(ctx, box, [{ offset: 0, color: set.accent }, { offset: 1, color: "#000000" }]);
        }
        // the picture is darkened so white type reads on any artwork (a bright cover would fail 7:1 otherwise)
        ctx.fillStyle = i === WORD_BAND && set.word ? "rgba(0, 0, 0, 0.55)" : "rgba(0, 0, 0, 0.3)";
        ctx.fillRect(box.x, box.y, box.width, box.height);
        ctx.restore();
    }

    if (set.word) {
        const word = fitWord(set.word);
        const bandBox: Rect = { x: 0, y: BAND_TOPS[WORD_BAND]! + offsets[WORD_BAND]!, width: REEL_WIDTH, height: BAND_HEIGHTS[WORD_BAND]! };
        ctx.save();
        ctx.beginPath();
        ctx.rect(bandBox.x, bandBox.y, bandBox.width, bandBox.height);
        ctx.clip();
        drawTextLayout(ctx, word, MARGIN, bandBox.y + (bandBox.height - word.height) / 2, { color: "#ffffff" });
        ctx.restore();
        guard?.track("band word", { x: MARGIN, y: BAND_TOPS[WORD_BAND]! + (BAND_HEIGHTS[WORD_BAND]! - word.height) / 2, width: word.width, height: word.height });
    }
}

let measureCtx: Ctx | null = null;
function measure(): Ctx {
    measureCtx ??= createCanvas(16, 16).getContext("2d");
    return measureCtx;
}

const wordCache = new Map<string, TextLayout>();
function fitWord(word: string): TextLayout {
    const cached = wordCache.get(word);
    if (cached) return cached;
    const layout = layoutText(measure(), word, { maxWidth: REEL_SAFE_AREA.width, maxLines: 1, size: 360, minSize: 90, lineHeight: 1 });
    if (wordCache.size > 64) wordCache.clear();
    wordCache.set(word, layout);
    return layout;
}

// ---- cards ------------------------------------------------------------------------------------------------------

export interface SummaryRow { label: string, title: string, subtitle: string | null, image: Image | null, round?: boolean }

export interface CardSpec {
    name: string,
    accent: string,
    hero: Image | null,
    heroFocus?: Point,
    label: string,
    body?: TextRun[],
    /** the list scene */
    list?: { short: string, name: string }[],
    rows?: SummaryRow[],
    bigText?: string,
    audio?: ReelAudio | null
}

interface PreparedCard {
    spec: CardSpec,
    body: TextLayout | null,
    labelLayout: TextLayout,
    listLayouts: { short: TextLayout, name: TextLayout }[],
    rowLayouts: { label: TextLayout, title: TextLayout, subtitle: TextLayout | null }[],
    big: TextLayout | null
}

const LABEL_Y = 318;
const BODY_Y = 392;
const BODY_MAX_HEIGHT = 640;
const LIST_Y = 392;
const LIST_PITCH = 54;
const ROW_Y = 392;
const ROW_PITCH = 236;
const ROW_IMAGE = 168;

function labelOptions(width = REEL_SAFE_AREA.width) {
    return { maxWidth: width, maxLines: 1, size: 40, minSize: 28, family: sansFamily(), weight: 700 as const, lineHeight: 1.2 };
}

function prepare(spec: CardSpec): PreparedCard {
    const ctx = measure();
    const body = spec.body
        ? layoutText(ctx, spec.body, { maxWidth: REEL_SAFE_AREA.width, maxHeight: BODY_MAX_HEIGHT, size: 78, minSize: 46, lineHeight: 1.14 })
        : null;

    return {
        spec,
        body,
        labelLayout: layoutText(ctx, spec.label, labelOptions()),
        listLayouts: (spec.list ?? []).map((row) => ({
            short: layoutText(ctx, row.short, { maxWidth: 170, maxLines: 1, size: 40, minSize: 28, family: sansFamily(), weight: 600, lineHeight: 1.2 }),
            name: layoutText(ctx, row.name, { maxWidth: REEL_SAFE_AREA.width - 190, maxLines: 1, size: 52, minSize: 30, lineHeight: 1.1 })
        })),
        rowLayouts: (spec.rows ?? []).map((row) => ({
            label: layoutText(ctx, row.label, { maxWidth: REEL_SAFE_AREA.width - ROW_IMAGE - 36, maxLines: 1, size: 34, minSize: 26, family: sansFamily(), weight: 700, lineHeight: 1.2 }),
            title: layoutText(ctx, row.title, { maxWidth: REEL_SAFE_AREA.width - ROW_IMAGE - 36, maxLines: 2, maxHeight: 150, size: 66, minSize: 40, lineHeight: 1.05 }),
            subtitle: row.subtitle ? layoutText(ctx, row.subtitle, { maxWidth: REEL_SAFE_AREA.width - ROW_IMAGE - 36, maxLines: 1, size: 42, minSize: 28, lineHeight: 1.1 }) : null
        })),
        big: spec.bigText ? layoutText(ctx, spec.bigText, { maxWidth: REEL_SAFE_AREA.width, maxLines: 1, size: 460, minSize: 200, lineHeight: 1 }) : null
    };
}

/** draws the lines of a block one after another, each fading and rising into place a beat after the one before */
function drawRevealed(ctx: Ctx, layout: TextLayout, x: number, y: number, t: number, start: number, guard: BoundsGuard | undefined, name: string): void {
    layout.lines.forEach((line, i) => {
        const progress = animate(t, start + i * 0.09, 0.45, "easeOutCubic");
        if (progress <= 0) return;
        const single: TextLayout = { ...layout, lines: [{ ...line, top: 0, baseline: line.baseline - line.top }], height: layout.lineHeightPx };
        const dy = (1 - progress) * 26;
        drawTextLayout(ctx, single, x, y + line.top + dy, { opacity: progress, boxWidth: REEL_SAFE_AREA.width });
    });
    guard?.track(name, { x, y, width: layout.width, height: layout.height });
}

function drawHeader(ctx: Ctx, card: PreparedCard, headerLeft: string, headerRight: string, guard?: BoundsGuard): void {
    // a little darkening under the header: it sits on a flat accent most of the time, on pictures while the bands pass
    fillVerticalGradient(ctx, { x: 0, y: 0, width: REEL_WIDTH, height: 300 }, [{ offset: 0, color: "rgba(0, 0, 0, 0.42)" }, { offset: 1, color: "rgba(0, 0, 0, 0)" }]);
    const left = drawSingleLine(ctx, headerLeft, MARGIN, 96, { maxWidth: 420, size: 60, minSize: 36, color: "#ffffff", lineHeight: 1.1 });
    const right = drawSingleLine(ctx, headerRight, REEL_WIDTH - MARGIN, 104, { maxWidth: 480, size: 46, minSize: 28, color: "#ffffff", align: "right", lineHeight: 1.1 });
    guard?.track("header left", left);
    guard?.track("header right", right);
    void card;
}

function drawCard(ctx: Ctx, card: PreparedCard, t: number, frame: { duration: number }, guard?: BoundsGuard): void {
    const { spec } = card;
    ctx.fillStyle = spec.accent;
    ctx.fillRect(0, 0, REEL_WIDTH, REEL_HEIGHT);

    // the picture: slowly pushed in over the card's hold (the one thing that is never perfectly still)
    const drift = 1 + 0.05 * clamp01(t / frame.duration);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, REEL_WIDTH, REEL_HEIGHT);
    ctx.clip();
    withTransform(ctx, HERO, { scaleX: drift, anchor: { x: 0.5, y: 1 } }, () => {
        if (spec.hero) drawImageFitted(ctx, spec.hero, HERO, { mode: "cover", focus: spec.heroFocus ?? { x: 0.5, y: 0.5 } });
        else fillVerticalGradient(ctx, HERO, [{ offset: 0, color: spec.accent }, { offset: 1, color: "#000000" }]);
    });
    ctx.restore();
    guard?.track("hero", HERO, { allowOutside: true });

    // accent at the top, falling to black, the picture showing through below
    fillVerticalGradient(ctx, { x: 0, y: 0, width: REEL_WIDTH, height: REEL_HEIGHT }, [
        { offset: 0, color: spec.accent },
        { offset: 0.37, color: spec.accent },
        { offset: 0.53, color: "rgba(0, 0, 0, 0.93)" },
        { offset: 0.68, color: "rgba(0, 0, 0, 0)" }
    ]);

    const reveal = Math.max(0, t - ENTER_SECONDS * 0.45);
    ctx.fillStyle = "#ffffff";

    drawRevealed(ctx, card.labelLayout, MARGIN, LABEL_Y, reveal, 0, guard, "label");

    if (card.body) drawRevealed(ctx, card.body, MARGIN, BODY_Y, reveal, 0.12, guard, "body");

    card.listLayouts.forEach((row, i) => {
        const progress = animate(reveal, 0.1 + i * 0.05, 0.4, "easeOutCubic");
        if (progress <= 0) return;
        const y = LIST_Y + i * LIST_PITCH;
        const dy = (1 - progress) * 18;
        const a = drawTextLayout(ctx, row.short, MARGIN, y + dy + (row.name.height - row.short.height) / 2, { opacity: progress });
        const b = drawTextLayout(ctx, row.name, MARGIN + 190, y + dy, { opacity: progress });
        guard?.track(`list ${i}`, { x: MARGIN, y, width: 190 + b.width, height: Math.max(a.height, b.height) });
    });

    card.rowLayouts.forEach((row, i) => {
        const source = spec.rows![i]!;
        const progress = animate(reveal, 0.08 + i * 0.16, 0.5, "easeOutCubic");
        if (progress <= 0) return;
        const y = ROW_Y + i * ROW_PITCH;
        const dy = (1 - progress) * 30;
        ctx.save();
        ctx.globalAlpha *= progress;
        const imageBox: Rect = { x: MARGIN, y: y + dy, width: ROW_IMAGE, height: ROW_IMAGE };
        if (source.image) drawImageFitted(ctx, source.image, imageBox, { mode: "cover", radius: source.round ? "circle" : 22 });
        else fillVerticalGradient(ctx, imageBox, [{ offset: 0, color: "rgba(255, 255, 255, 0.25)" }, { offset: 1, color: "rgba(0, 0, 0, 0.5)" }]);
        const textX = MARGIN + ROW_IMAGE + 36;
        const label = drawTextLayout(ctx, row.label, textX, y + dy);
        const title = drawTextLayout(ctx, row.title, textX, y + dy + row.label.height + 4);
        const subtitle = row.subtitle ? drawTextLayout(ctx, row.subtitle, textX, y + dy + row.label.height + 8 + row.title.height) : null;
        ctx.restore();
        guard?.track(`row ${i}`, { x: MARGIN, y, width: REEL_SAFE_AREA.width, height: Math.max(ROW_IMAGE, label.height + title.height + (subtitle?.height ?? 0) + 12) });
    });

    if (card.big) {
        // the year, large, over the bottom of the picture: darkened first, white type needs a dark ground to hold 7:1
        const progress = animate(reveal, 0.5, 0.7, "easeOutCubic");
        if (progress > 0) {
            fillVerticalGradient(ctx, { x: 0, y: 1300, width: REEL_WIDTH, height: 620 }, [{ offset: 0, color: "rgba(0, 0, 0, 0)" }, { offset: 1, color: "rgba(0, 0, 0, 0.6)" }]);
            // it rises 30 px into its place, which stays inside the margin even at the start of the slide
            const y = REEL_HEIGHT - MARGIN - 30 - card.big.height + (1 - progress) * 30;
            drawTextLayout(ctx, card.big, MARGIN, y, { opacity: progress });
            guard?.track("year", { x: MARGIN, y, width: card.big.width, height: card.big.height });
        }
    }
}

// ---- scenes -----------------------------------------------------------------------------------------------------

interface SceneTiming { duration: number, enter: number, exit: number }

function transitionTracks(timing: SceneTiming) {
    const enter = timing.enter > 0 ? track([{ t: 0, value: 0 }, { t: timing.enter, value: 1, easing: "easeOutCubic" }]) : null;
    const exit = timing.exit > 0 ? track([{ t: timing.duration - timing.exit, value: 0 }, { t: timing.duration, value: 1, easing: "easeInCubic" }]) : null;
    return { enter, exit };
}

/** how fast the bands and cards are going, 0..1: the scene's motion blur */
function motionOf(timing: SceneTiming): (t: number) => number {
    const { enter, exit } = transitionTracks(timing);
    return (t) => {
        let speed = 0;
        if (enter && t < timing.enter + 0.05) speed = Math.max(speed, Math.abs(enter.speedAt(t)));
        if (exit && t > timing.duration - timing.exit - 0.05) speed = Math.max(speed, Math.abs(exit.speedAt(t)));
        // about 3.3 progress-per-second is the peak of either curve
        return clamp01(speed / 3.3);
    };
}

function makeCardScene(spec: CardSpec, before: BandSet, after: BandSet | null, timing: SceneTiming, headers: { left: string, right: string }, audio: AudioClip[], guard?: BoundsGuard): Scene {
    const card = prepare(spec);
    const { enter, exit } = transitionTracks(timing);

    return {
        name: spec.name,
        duration: timing.duration,
        motion: motionOf(timing),
        audio,
        draw(ctx, t, frame) {
            const entering = enter !== null && t < timing.enter;
            const leaving = exit !== null && t > timing.duration - timing.exit;
            // behind the gap that opens between the card and the bands: the colour of the bands' own card, not black
            ctx.fillStyle = leaving && after ? after.accent : before.accent;
            ctx.fillRect(0, 0, REEL_WIDTH, REEL_HEIGHT);
            ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
            ctx.fillRect(0, 0, REEL_WIDTH, REEL_HEIGHT);

            // the card, carried by the same upward flow as the bands
            let cardOffset = 0;
            if (entering) cardOffset = (1 - enter!.at(t)) * REEL_HEIGHT;
            if (leaving) cardOffset = -exit!.at(t) * REEL_HEIGHT;

            if (cardOffset < REEL_HEIGHT && cardOffset > -REEL_HEIGHT) {
                ctx.save();
                ctx.translate(0, cardOffset);
                drawCard(ctx, card, t, frame, guard);
                ctx.restore();
            }

            if (entering) {
                const p = enter!.at(t);
                drawBands(ctx, before, BAND_SPEED.map((m) => -p * REEL_HEIGHT * m), guard);
            } else if (leaving && after) {
                const x = exit!.at(t);
                drawBands(ctx, after, BAND_SPEED.map((m) => (1 - x) * REEL_HEIGHT * m), guard);
            }

            drawHeader(ctx, card, headers.left, headers.right, guard);
        }
    };
}

// ---- the reel ---------------------------------------------------------------------------------------------------

interface Planned { spec: CardSpec, audio: ReelAudio | null, word: string | null }

/** the cards of a reel, in order, from what the year held. Pure: no files, no network. */
export async function planCards(input: ReelInput): Promise<Planned[]> {
    const copy = copyFor(input.locale);
    const loc = input.locale;
    const planned: Planned[] = [];
    let accentIndex = 0;

    const hero0 = input.artist?.image ?? input.album?.cover ?? input.track?.cover ?? input.pool[0] ?? null;
    const topArtistName = input.artist?.name ?? "";

    planned.push({
        spec: {
            name: "year",
            accent: accentFor(hero0, accentIndex++),
            hero: hero0,
            heroFocus: { x: 0.5, y: 0.3 },
            label: copy.year.label.replace("{year}", String(input.year)),
            body: richText(input.perDayMinutes < 1 ? copy.year.bodyLight : input.streakDays >= 3 ? copy.year.bodyStreak : copy.year.body, {
                minutes: formatMinutes(input.totalMinutes, loc),
                perDay: formatMinutes(input.perDayMinutes, loc),
                streak: formatNumber(input.streakDays, loc),
                artist: topArtistName || "…"
            })
        },
        audio: (await input.randomAudio?.(() => true)) ?? input.track?.audio ?? null,
        word: String(input.year)
    });
    // no artist to credit: the sentence loses its last clause rather than ending on "…"
    if (!topArtistName) {
        const body = planned[0]!.spec.body!;
        const last = body[body.length - 1]!;
        last.text = last.text.replace(/\s*…\s*[^.]*\.?$/, "").replace(/\s*\.?\s*$/, ".");
    }

    if (input.artist) {
        const a = input.artist;
        planned.push({
            spec: {
                name: "artist",
                accent: accentFor(a.image, accentIndex++),
                hero: a.image,
                heroFocus: { x: 0.5, y: 0.25 },
                label: copy.artist.label,
                body: richText(input.uniqueArtists > 1 ? copy.artist.body : copy.artist.bodyOne, {
                    artist: a.name,
                    count: formatNumber(input.uniqueArtists, loc),
                    minutes: formatMinutes(a.minutes, loc)
                })
            },
            audio: a.audio ?? null,
            word: a.name
        });
    }

    if (input.album) {
        const a = input.album;
        planned.push({
            spec: {
                name: "album",
                accent: accentFor(a.cover, accentIndex++),
                hero: a.cover,
                label: copy.album.label,
                body: richText(a.topTrack ? copy.album.withTrack : copy.album.body, {
                    album: a.title, artist: a.artist, track: a.topTrack ?? "", minutes: formatMinutes(a.minutes, loc)
                })
            },
            audio: a.audio ?? null,
            word: a.title
        });
    }

    if (input.track) {
        const s = input.track;
        planned.push({
            spec: {
                name: "track",
                accent: accentFor(s.cover, accentIndex++),
                hero: s.cover,
                label: copy.track.label,
                body: richText(copy.track.body, {
                    track: s.title, artist: s.artist, plays: formatPlays(s.plays, loc), count: formatNumber(input.uniqueTracks, loc)
                })
            },
            audio: s.audio ?? null,
            word: s.title
        });
    }

    if (input.months && input.months.length >= 3) {
        planned.push({
            spec: {
                name: "months",
                accent: accentFor(input.artist?.image ?? hero0, accentIndex++),
                hero: input.artist?.image ?? hero0,
                heroFocus: { x: 0.5, y: 0.25 },
                label: copy.months.label,
                list: input.months.slice(0, 12).map((m) => ({ short: monthShort(m.month, loc), name: m.artist }))
            },
            audio: input.artist?.audio ?? null,
            word: null
        });
    }

    const rows: SummaryRow[] = [];
    if (input.artist) rows.push({ label: copy.summary.artist, title: input.artist.name, subtitle: null, image: input.artist.image, round: true });
    if (input.album) rows.push({ label: copy.summary.album, title: input.album.title, subtitle: input.album.artist, image: input.album.cover });
    if (input.track) rows.push({ label: copy.summary.track, title: input.track.title, subtitle: input.track.artist, image: input.track.cover });
    const finalHero = input.album?.cover ?? input.track?.cover ?? hero0;
    planned.push({
        spec: {
            name: "summary",
            accent: accentFor(finalHero, accentIndex),
            hero: finalHero,
            label: copy.kicker.top,
            rows,
            bigText: String(input.year)
        },
        audio: (await input.randomAudio?.(() => true)) ?? input.track?.audio ?? null,
        word: null
    });

    return planned;
}

function bandSetFor(index: number, planned: Planned[], pool: Image[], word: string | null): BandSet {
    const heroes = planned.map((p) => p.spec.hero).filter((h): h is Image => !!h);
    const sources = [...heroes, ...pool];
    const pictures: (Image | null)[] = [];
    for (let i = 0; i < BAND_HEIGHTS.length; i++) {
        pictures.push(sources.length > 0 ? sources[(index + i * 2) % sources.length]! : null);
    }
    return { pictures, word, accent: planned[Math.min(index, planned.length - 1)]?.spec.accent ?? "#303030" };
}

/** The whole reel as a composition for the toolkit's renderer. */
export async function buildReelComposition(input: ReelInput, options: ReelOptions = {}): Promise<Composition> {
    const copy = copyFor(input.locale);
    const planned = await planCards(input);
    const headers = { left: copy.brand, right: copy.tag.replace("{yy}", String(input.year % 100).padStart(2, "0")) };

    // boundary k joins card k-1 to card k; the one before the first card is the intro, and the word on it is the
    // card's own (the year, an artist's name...)
    const boundaries = planned.map((p, i) => bandSetFor(i, planned, input.pool, p.word));
    const scenes: Scene[] = [];

    planned.forEach((p, i) => {
        const last = i === planned.length - 1;
        const timing: SceneTiming = {
            duration: last ? FINAL_SCENE_SECONDS : SCENE_SECONDS,
            enter: ENTER_SECONDS,
            exit: last ? 0 : EXIT_SECONDS
        };

        const audio: AudioClip[] = [];
        if (p.audio) {
            const length = timing.duration + (last ? 0 : AUDIO_OVERLAP_SECONDS);
            audio.push({
                path: p.audio.path,
                start: 0,
                duration: length,
                sourceStart: excerptStart(p.audio.durationSeconds, length, EXCERPT_START_RATIO),
                fadeIn: i === 0 ? 0.6 : AUDIO_OVERLAP_SECONDS,
                fadeOut: last ? 1.6 : AUDIO_OVERLAP_SECONDS + 0.3,
                volume: 0.95
            });
        }

        scenes.push(makeCardScene(
            p.spec,
            boundaries[i]!,
            last ? null : boundaries[i + 1]!,
            timing,
            headers,
            audio,
            options.guard
        ));
    });

    return { width: REEL_WIDTH, height: REEL_HEIGHT, fps: REEL_FPS, scenes };
}

// the white-on-accent promise, checkable by tests and the preview
export function accentContrast(accent: string): number {
    return contrastRatio(accent, "#ffffff");
}

