// global "Now Playing" audio engine: one <audio> element shared across every page via useState
import type { MediaRow } from "~~/server/core/library";
import { reportRecListen } from "~/composables/useRecFeedback";
import type { RecentlyPlayedType } from "~~/server/core/recentlyPlayed";
import type { Ref } from "vue";
import { enqueuePlayEvent, bindPlayTracking, getHistoryState, isTrackingSuppressed, reportNowPlaying, useHistoryEnabled, type PlaySource } from "./usePlayTracking";
import { usePlaybackSettings, type PlaybackSettings } from "./usePlaybackSettings";
import { useAuthToken } from "./useAuthToken";
import { arrangeShuffled, shuffleUpcoming } from "~/utils/shuffle";

export type RepeatMode = "off" | "queue" | "track";

export interface PlayOptions {
    shuffled?: boolean;
}

export interface PlayContext {
    type: RecentlyPlayedType;
    refId: string;
}

// fire-and-forget: recording a recently-played entry should never block/break playback
function recordRecentlyPlayed(context: PlayContext) {
    if (!import.meta.client) return;
    const token = useAuthToken().token.value;
    if (!token) return;

    $fetch("/api/v1/library/recently-played", {
        method: "POST",
        headers: { Authorization: token },
        body: { type: context.type, refId: context.refId }
    }).catch(() => {});
}

// --- listening-history capture ----------------------------------------------------------------------
//
// A "segment" is one continuous listen of one track: from the moment it starts playing until it is replaced,
// skipped, stopped or reaches its end. It exists because the player had no time accounting at all - the
// audio element reports a position, not how long a human actually spent listening to it.
//
// Elapsed time is measured in WALL CLOCK (Date.now() deltas across playing intervals), never as a difference
// in `currentTime`. That is the whole reason seeking needs no special handling: dragging the scrubber to the
// last second of a track moves currentTime by three minutes but costs the listener nothing, and only a
// wall-clock measure refuses to credit it.
interface Segment {
    track: MediaRow;
    playlistId: string | null;
    source: PlaySource;
    startedAtMs: number;
    accumulatedMs: number;
    /** Date.now() when the current playing interval began; null while paused */
    lastResumeMs: number | null;
    /** furthest position reached, in seconds - decides skip vs. complete */
    maxPositionSec: number;
}

let segment: Segment | null = null;

// crypto.randomUUID() only exists in a secure context (https, or localhost) - on a plain-http LAN address it's
// simply undefined, and calling it throws synchronously inside endSegment(), which is invoked from loadCurrent()
// and the "ended" listener alike, killing playback advance/switching before it gets to touch the audio element
function randomEventId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.random() * 16 | 0;
        return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
    });
}

// where the current queue came from, so tracks reached by queue advance or repeat are attributed to the same
// album/playlist the user actually pressed play on
let currentContext: PlayContext | null = null;

// mirrors insightsConfig.nearCompleteRatio on the server. A play that got this far counts as finished even
// if the element never fired "ended" - which is what happens when someone hits Next during an outro.
const NEAR_COMPLETE_RATIO = 0.85;

function contextToSource(context: PlayContext | null): PlaySource {
    // PlayContext.type already maps 1:1 onto the server's `source` enum; no context means the track was
    // played straight from the library
    return context ? (context.type as PlaySource) : "library";
}

function startSegment(track: MediaRow) {
    if (!import.meta.client) return;
    reportNowPlaying(track.id);
    segment = {
        track,
        playlistId: currentContext?.type === "playlist" ? currentContext.refId : null,
        source: contextToSource(currentContext),
        startedAtMs: Date.now(),
        accumulatedMs: 0,
        lastResumeMs: null,
        maxPositionSec: 0
    };
}

// folds the interval in progress into the running total; called on pause and again when the segment ends
function accumulateSegment() {
    if (!segment || segment.lastResumeMs === null) return;
    segment.accumulatedMs += Date.now() - segment.lastResumeMs;
    segment.lastResumeMs = null;
}

type SegmentEnd = "ended" | "skipped" | "replaced" | "stopped";

function endSegment(reason: SegmentEnd) {
    if (!segment) return;

    accumulateSegment();
    const finished = segment;
    segment = null;

    if (finished.accumulatedMs <= 0) return;
    // a listen that came from a Discover card is that card's reward (useRecFeedback.ts)
    reportRecListen(finished.track.id, finished.startedAtMs, finished.accumulatedMs);

    const trackDurationSec = finished.track.duration;
    const completed = reason === "ended"
        || (trackDurationSec > 0 && finished.maxPositionSec >= trackDurationSec * NEAR_COMPLETE_RATIO);

    enqueuePlayEvent({
        event_id: randomEventId(),
        track_id: finished.track.id,
        playlist_id: finished.playlistId,
        started_at: finished.startedAtMs,
        duration_ms: Math.round(finished.accumulatedMs),
        completed,
        source: finished.source
    });
}

export type QueuePosition = "next" | "end";

export interface PlayerState {
    /**
     * the whole playback context (what Previous walks back through and repeat-queue loops over). The *queue*
     * the user sees and edits is only what comes after `currentIndex` - see upcomingStart()
     */
    queue: MediaRow[];
    currentIndex: number;
    /** recently played tracks, oldest first, never the current one - see recordHistory() */
    history: MediaRow[];
    isPlaying: boolean;
    isLoading: boolean;
    currentTime: number;
    duration: number;
    volume: number;
    muted: boolean;
    repeat: RepeatMode;
}

// --- playback history ---------------------------------------------------------------------------------
//
// The queue panel's read-only "History": the last HISTORY_SIZE tracks played, oldest first. A track goes in
// when playback *leaves* it for a different track (or stops), so the current track is never listed, a track
// looped four times is listed once, and the same track is never listed twice in a row. Only recorded while
// the account's "Listening history" setting isn't confirmed off, and never for the highlight reel's excerpts.
//
// It lives in PlayerState rather than its own store so Nafyn Unity carries it to every other device for free:
// the master's history is the history.

const HISTORY_SIZE = 50;

// the track the active deck holds, i.e. the one recordHistory() files away when playback moves off it
let loadedTrack: MediaRow | null = null;

// set while the current track was started from the history: playing an entry of the history must leave the
// history exactly as it was, so neither the track it interrupted nor the entry itself is recorded on leaving
let loadedTrackExempt = false;

function recordHistory(state: PlayerState, track: MediaRow) {
    if (getHistoryState() === "disabled") {
        if (state.history.length > 0) state.history = [];
        return;
    }
    if (isTrackingSuppressed()) return;
    if (state.history[state.history.length - 1]?.id === track.id) return;

    state.history.push(track);
    if (state.history.length > HISTORY_SIZE) state.history.splice(0, state.history.length - HISTORY_SIZE);
}

// called with the track that is about to become the loaded one (null when playback stops)
function leaveLoadedTrack(state: PlayerState, next: MediaRow | null) {
    if (loadedTrack && !loadedTrackExempt && loadedTrack.id !== next?.id) recordHistory(state, loadedTrack);
    loadedTrack = next;
    loadedTrackExempt = false;
}

// first index of the user-facing queue: everything after the current track
function upcomingStart(state: PlayerState): number {
    return state.currentIndex + 1;
}

// resolves a queue index sent by a UI - possibly a Unity slave rendering a state that is a second old, during
// which the master may have moved on - to where that track actually is in the upcoming part of the queue now.
// -1 when it's no longer there.
function resolveUpcomingIndex(state: PlayerState, index: number, trackId: string): number {
    const start = upcomingStart(state);
    if (index >= start && state.queue[index]?.id === trackId) return index;
    for (let i = start; i < state.queue.length; i++) {
        if (state.queue[i]!.id === trackId) return i;
    }
    return -1;
}

// --- audio engine: two decks ----------------------------------------------------------------------------
//
// Two <audio> elements ("decks") take turns being the active one. The idle deck preloads whatever plays
// next during the last PRELOAD_LEAD_SEC of the current track, so both automatic transitions and a Next press
// near the end start from an already-buffered element. A crossfade plays both decks at once: the incoming
// deck becomes active (it owns `state` from the first instant) while the outgoing one fades out and is
// retired on its own "ended". Every element event listener checks it comes from the active deck - the
// outgoing/idle deck must never write to `state`.
//
// Fades run on Web Audio GainNodes, not `el.volume`: gain automation is scheduled on the audio thread, so it
// stays sample-accurate and smooth even in a hidden tab where timers and rAF are throttled. Without Web
// Audio (context creation failed) crossfading is simply disabled and transitions stay hard cuts.

interface Deck {
    el: HTMLAudioElement;
    gain: GainNode | null;
    /** track the element holds; for the idle deck, non-null means "preloaded, paused at 0, ready to go" */
    trackId: string | null;
}

interface Crossfade {
    outgoing: Deck;
    incoming: Deck;
    /** AudioContext time the gain ramps finish; Infinity until the incoming deck actually starts playing */
    endsAt: number;
}

const PRELOAD_LEAD_SEC = 30;
const MIN_CROSSFADE_SEC = 0.5;
const HAVE_FUTURE_DATA = 3;

let decks: [Deck, Deck] | null = null;
let activeDeckIndex = 0;
let crossfade: Crossfade | null = null;

// Web Audio analyser fed by both decks, used by NowPlaying's background gradient to pulse with the actual
// bass energy of whatever is playing rather than a guessed BPM. createMediaElementSource can only ever be
// called once per element, so the whole graph is built once, together with the decks.
let audioCtx: AudioContext | null = null;
let analyserNode: AnalyserNode | null = null;
let analyserData: Uint8Array<ArrayBuffer> | null = null;

// captured from usePlayer()'s setup context, since element event listeners run outside any Nuxt context
let playbackSettings: Ref<PlaybackSettings> | null = null;

// 0..1 average energy of the low-frequency bins ("bass") for the current playback instant - a cheap,
// dependency-free stand-in for real beat detection that still moves in time with the actual audio
export function getBassLevel(): number {
    if (!analyserNode || !analyserData) return 0;
    analyserNode.getByteFrequencyData(analyserData);
    const bassBins = 8;
    let sum = 0;
    for (let i = 0; i < bassBins; i++) sum += analyserData[i] ?? 0;
    return sum / bassBins / 255;
}

function buildGraph(els: HTMLAudioElement[]): (GainNode | null)[] {
    try {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;
        // the analyser only taps the signal on its way to the destination - without this connection the
        // elements go silent
        analyser.connect(ctx.destination);

        const gains = els.map((el) => {
            const gain = ctx.createGain();
            ctx.createMediaElementSource(el).connect(gain);
            gain.connect(analyser);
            return gain;
        });

        audioCtx = ctx;
        analyserNode = analyser;
        analyserData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        return gains;
    } catch {
        return els.map(() => null);
    }
}

function getDecks(state: PlayerState): [Deck, Deck] {
    if (decks) return decks;

    const els = [new Audio(), new Audio()];
    for (const el of els) {
        el.preload = "auto";
        el.volume = state.volume / 5;
        el.muted = state.muted;
    }
    const gains = buildGraph(els);
    decks = [
        { el: els[0]!, gain: gains[0] ?? null, trackId: null },
        { el: els[1]!, gain: gains[1] ?? null, trackId: null }
    ];
    for (const deck of decks) bindDeckEvents(deck, state);
    return decks;
}

function activeDeck(state: PlayerState): Deck {
    return getDecks(state)[activeDeckIndex] as Deck;
}

function idleDeck(state: PlayerState): Deck {
    return getDecks(state)[1 - activeDeckIndex] as Deck;
}

function isActive(deck: Deck): boolean {
    return decks !== null && decks[activeDeckIndex] === deck;
}

// the element's sound only reaches speakers through this context (see buildGraph) - browsers are free to
// auto-suspend it after a stretch of silence (e.g. while the user is just browsing between tracks), and only
// resuming reactively from the element's own "play" event is too late to unmute *that* play() call. Called
// proactively, in the same synchronous gesture that requests playback, so the very first sound isn't silent.
function resumeAudioContext() {
    if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});
}

function getAudioEl(state: PlayerState): HTMLAudioElement {
    return activeDeck(state).el;
}

function bindDeckEvents(deck: Deck, state: PlayerState) {
    const el = deck.el;

    el.addEventListener("timeupdate", () => {
        if (!isActive(deck)) return;
        state.currentTime = el.currentTime;
        if (segment && el.currentTime > segment.maxPositionSec) segment.maxPositionSec = el.currentTime;
        updatePositionState(el);
        onActiveTimeUpdate(state, deck);
    });
    el.addEventListener("durationchange", () => {
        if (!isActive(deck)) return;
        state.duration = Number.isFinite(el.duration) ? el.duration : 0;
        updatePositionState(el);
    });
    el.addEventListener("play", () => {
        if (!isActive(deck)) return;
        state.isPlaying = true;
        if (segment && segment.lastResumeMs === null) segment.lastResumeMs = Date.now();
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        resumeAudioContext();
    });
    el.addEventListener("pause", () => {
        if (!isActive(deck)) return;
        state.isPlaying = false;
        // paused time is not listening time
        accumulateSegment();
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    });
    el.addEventListener("waiting", () => { if (isActive(deck)) state.isLoading = true; });
    el.addEventListener("canplay", () => { if (isActive(deck)) state.isLoading = false; });
    el.addEventListener("ended", () => {
        if (crossfade?.outgoing === deck) {
            finishCrossfade();
            return;
        }
        if (!isActive(deck)) return;

        const finishedTrack = segment?.track ?? null;
        endSegment("ended");

        if (state.repeat === "track") {
            el.currentTime = 0;
            resumeAudioContext();
            el.play().catch(() => { state.isPlaying = false; });
            // repeat-track replays without going through loadCurrent(), so nothing else would open a new
            // segment - this line is what makes looping a track count every single time round, with no caps
            // and no dampening. That is deliberate and specified; please don't "fix" it.
            if (finishedTrack) startSegment(finishedTrack);
            return;
        }
        goToOffset(state, 1);
    });
}

// the track an *automatic* advance would go to, or null when there is none (end of queue, repeat-one, or a
// one-track repeat-queue, which just restarts in place)
function autoNextIndex(state: PlayerState): number | null {
    if (state.repeat === "track") return null;
    const lastIndex = state.queue.length - 1;
    if (state.currentIndex < lastIndex) return state.currentIndex + 1;
    if (state.repeat === "queue" && lastIndex > 0) return 0;
    return null;
}

// consecutive tracks of the same album flow into each other as the artist sequenced them (live albums,
// DJ mixes, segued concept records) - fading them would ruin exactly the transitions that were meant to
// be heard. Anything else, including an album track followed by a later/earlier one of the same album, fades.
function isAlbumContinuation(from: MediaRow, to: MediaRow): boolean {
    return !!from.albumId
        && from.albumId === to.albumId
        && from.trackNumber !== null
        && to.trackNumber !== null
        && to.trackNumber === from.trackNumber + 1;
}

// seconds to crossfade from `current` into `next`, or 0 for a plain transition. Never more than half of
// either track, so a short interlude is never mostly buried under its neighbours.
function crossfadeSeconds(current: HTMLAudioElement, currentTrack: MediaRow, next: MediaRow): number {
    const settings = playbackSettings?.value;
    if (!settings?.crossfadeEnabled || !audioCtx) return 0;
    if (isAlbumContinuation(currentTrack, next)) return 0;

    let seconds = settings.crossfadeMs / 1000;
    seconds = Math.min(seconds, current.duration / 2);
    if (next.duration > 0) seconds = Math.min(seconds, next.duration / 2);
    return seconds >= MIN_CROSSFADE_SEC ? seconds : 0;
}

function loadIntoDeck(deck: Deck, track: MediaRow) {
    deck.el.src = trackStreamUrl(track);
    deck.el.load();
    deck.trackId = track.id;
}

function setGain(deck: Deck, value: number) {
    if (!deck.gain || !audioCtx) return;
    const param = deck.gain.gain;
    try {
        param.cancelScheduledValues(0);
        param.setValueAtTime(value, audioCtx.currentTime);
    } catch {
        // some browsers (Chrome) also reject the .value setter itself while a setValueCurveAtTime ramp is
        // still in flight ("Can't add events during a curve event") - nothing to fall back to but wait for
        // the curve to finish on its own
        try {
            param.value = value;
        } catch {
            // ignore
        }
    }
}

// equal-power curve: the summed loudness stays constant across the fade, where a linear one dips audibly
// in the middle
function equalPowerCurve(fadeIn: boolean): Float32Array<ArrayBuffer> {
    const steps = 128;
    const curve = new Float32Array(new ArrayBuffer(steps * 4));
    for (let i = 0; i < steps; i++) {
        const x = (i / (steps - 1)) * (Math.PI / 2);
        curve[i] = fadeIn ? Math.sin(x) : Math.cos(x);
    }
    return curve;
}

function onActiveTimeUpdate(state: PlayerState, deck: Deck) {
    if (crossfade) {
        // safety net in case the outgoing element never reports "ended" (e.g. wrong duration metadata)
        if (audioCtx && audioCtx.currentTime > crossfade.endsAt + 0.5) finishCrossfade();
        return;
    }

    const el = deck.el;
    if (el.paused || !Number.isFinite(el.duration) || el.duration <= 0) return;

    const nextIndex = autoNextIndex(state);
    if (nextIndex === null) return;
    const current = state.queue[state.currentIndex];
    const next = state.queue[nextIndex];
    if (!current || !next) return;

    const remaining = el.duration - el.currentTime;
    const idle = idleDeck(state);

    // re-checked on every tick rather than once, so a queue edit that changes what's next is picked up
    if (remaining <= PRELOAD_LEAD_SEC && idle.trackId !== next.id) {
        idle.el.pause();
        loadIntoDeck(idle, next);
    }

    const fade = crossfadeSeconds(el, current, next);
    if (fade > 0 && remaining <= fade) startCrossfade(state, nextIndex);
}

function startCrossfade(state: PlayerState, nextIndex: number) {
    const next = state.queue[nextIndex];
    if (!next) return;

    const outgoing = activeDeck(state);
    const incoming = idleDeck(state);
    if (incoming.trackId !== next.id || incoming.el.error) loadIntoDeck(incoming, next);
    else if (incoming.el.currentTime !== 0) incoming.el.currentTime = 0;

    const fade: Crossfade = { outgoing, incoming, endsAt: Number.POSITIVE_INFINITY };
    crossfade = fade;

    // repeat-queue wrapping round starts the source over
    if (nextIndex <= state.currentIndex) playedIds = [];
    // the outgoing track played to its natural end as far as the listener is concerned
    endSegment("ended");
    state.currentIndex = nextIndex;
    setGain(incoming, 0);
    activateDeck(state, incoming, next);

    const token = ++loadToken;
    incoming.el.play()
        .then(() => {
            // ramps start when the incoming deck is really producing sound, so a slow buffer can shorten
            // the overlap but never open a silent gap between the two tracks
            if (crossfade !== fade || !audioCtx) return;
            const remaining = outgoing.el.duration - outgoing.el.currentTime;
            const duration = Math.max(0.05, Number.isFinite(remaining) ? remaining : 0.05);
            const now = audioCtx.currentTime;
            try {
                outgoing.gain!.gain.cancelScheduledValues(0);
                outgoing.gain!.gain.setValueCurveAtTime(equalPowerCurve(false), now, duration);
                incoming.gain!.gain.cancelScheduledValues(0);
                incoming.gain!.gain.setValueCurveAtTime(equalPowerCurve(true), now, duration);
                fade.endsAt = now + duration;
            } catch {
                finishCrossfade();
            }
        })
        .catch(() => {
            if (token !== loadToken) return;
            state.isPlaying = false;
            finishCrossfade();
        });
}

// retires the outgoing deck and leaves the incoming one at full volume; also the abort path for any manual
// action (pause, seek, skip) that lands mid-fade
function finishCrossfade() {
    if (!crossfade) return;
    const { outgoing, incoming } = crossfade;
    crossfade = null;
    outgoing.el.pause();
    outgoing.trackId = null;
    setGain(incoming, 1);
}

// makes `deck` the active one and mirrors its element into `state`, which none of its events touched while idle
function activateDeck(state: PlayerState, deck: Deck, track: MediaRow) {
    // every track change - manual jump, automatic advance or crossfade - comes through here
    leaveLoadedTrack(state, track);
    playedIds = [...playedIds.filter((id) => id !== track.id), track.id];
    activeDeckIndex = getDecks(state).indexOf(deck);
    startSegment(track);
    state.currentTime = deck.el.currentTime;
    state.duration = Number.isFinite(deck.el.duration) ? deck.el.duration : 0;
    state.isLoading = deck.el.readyState < HAVE_FUTURE_DATA;
    updateMediaSessionMetadata(track);
}

function trackStreamUrl(track: MediaRow): string {
    const token = useAuthToken().token.value ?? "";
    return `/api/v1/library/${track.id}/stream?token=${encodeURIComponent(token)}`;
}

// populates the OS/browser "now playing" surface (iOS/macOS Control Center, Windows media overlay, Chrome media hub, etc.)
function updateMediaSessionMetadata(track: MediaRow) {
    if (!import.meta.client || !("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: track.album ?? "",
        artwork: (track.coverArt || track.hasCustomCover) ? [{ src: coverSrc(track, 500), sizes: "500x500", type: "image/jpeg" }] : [{ src: `../assets/no-cover.png`, sizes: "1000x1000", type: "image/png" }]
    });
}

// tells the OS where in the track we are, so its scrubber/lock-screen progress bar stays in sync
function updatePositionState(el: HTMLAudioElement) {
    if (!import.meta.client || !("mediaSession" in navigator)) return;
    if (!Number.isFinite(el.duration) || el.duration <= 0) return;
    try {
        navigator.mediaSession.setPositionState({
            duration: el.duration,
            playbackRate: el.playbackRate,
            position: Math.min(el.currentTime, el.duration)
        });
    } catch {
        // position can be briefly out of range while a new track's src is still swapping in
    }
}

// bumped on every load/crossfade so a play() promise from a since-superseded one can tell it's stale and
// not stomp state.isPlaying for whatever track is actually loaded now
let loadToken = 0;

// the songs heard from the current source (the album, playlist or list the queue was started from), oldest first:
// a shuffle of that source leaves them out. Unrelated to `state.history`, which spans every source.
let playedIds: string[] = [];
// what `playedIds` belongs to: the play context, or else the set of songs that were started
let sourceKey: string | null = null;
let sourceIds = new Set<string>();

// forgets what was heard when `queue` is another source than the one before
function enterSource(queue: MediaRow[], context?: PlayContext) {
    const key = context ? `${context.type}:${context.refId}` : null;
    const ids = new Set(queue.map((t) => t.id));
    const same = key === null
        ? sourceKey === null && ids.size === sourceIds.size && [...ids].every((id) => sourceIds.has(id))
        : key === sourceKey;
    if (!same) playedIds = [];
    sourceKey = key;
    sourceIds = ids;
}

// loads whatever `state.currentIndex` now points to - a manual jump (play, skip, queue click) or an automatic
// advance with no crossfade. Uses the idle deck when it already has that track preloaded.
function loadCurrent(state: PlayerState, autoplay: boolean) {
    if (!import.meta.client) return;
    const track = state.queue[state.currentIndex];
    if (!track) return;

    // the single chokepoint for "the current track is no longer the current track" - play(), skipToIndex()
    // and goToOffset() all arrive here, so closing the outgoing segment once covers all three
    endSegment("replaced");
    finishCrossfade();

    let deck = activeDeck(state);
    const idle = idleDeck(state);
    if (idle.trackId === track.id && !idle.el.error) {
        deck.el.pause();
        deck.trackId = null;
        deck = idle;
        if (deck.el.currentTime !== 0) deck.el.currentTime = 0;
    } else {
        loadIntoDeck(deck, track);
    }
    setGain(deck, 1);
    activateDeck(state, deck, track);
    state.currentTime = 0;

    const token = ++loadToken;
    // rejects e.g. with AbortError when a later load interrupts this same play() call - if that happened,
    // the newer call already owns state.isPlaying and this stale rejection must not touch it
    if (autoplay) {
        resumeAudioContext();
        deck.el.play().catch(() => { if (token === loadToken) state.isPlaying = false; });
    }
}

function skipToIndex(state: PlayerState, index: number) {
    if (index < 0 || index >= state.queue.length) {
        stop(state);
        return;
    }
    state.currentIndex = index;
    loadCurrent(state, true);
}

// moves `offset` (+1/-1) tracks from the current one; with repeat-queue this wraps around instead of stopping at the ends. Returns false when there was nothing to do (caller decides the fallback, e.g. seeking to 0).
function goToOffset(state: PlayerState, offset: 1 | -1): boolean {
    const lastIndex = state.queue.length - 1;
    if (lastIndex < 0) return false;

    let target = state.currentIndex + offset;

    if (target < 0) {
        if (state.repeat !== "queue") return false;
        target = lastIndex;
    } else if (target > lastIndex) {
        if (state.repeat !== "queue") {
            stop(state);
            return true;
        }
        target = 0;
        playedIds = [];
    }

    state.currentIndex = target;
    loadCurrent(state, true);
    return true;
}

function stop(state: PlayerState) {
    endSegment("stopped");
    leaveLoadedTrack(state, null);
    finishCrossfade();
    if (import.meta.client && decks) {
        for (const deck of decks) {
            deck.el.pause();
            deck.el.removeAttribute("src");
            deck.el.load();
            deck.trackId = null;
        }
    }
    if (import.meta.client && "mediaSession" in navigator) {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = "none";
    }
    state.queue = [];
    state.currentIndex = -1;
    state.isPlaying = false;
    state.isLoading = false;
    state.currentTime = 0;
    state.duration = 0;
    // back to what a fresh page load looks like: nothing is playing, so nothing is "where it came from" either
    // (volume, mute and repeat are the listener's settings, not playback state, and stay)
    currentContext = null;
    playedIds = [];
    sourceKey = null;
    sourceIds = new Set();
}

let mediaSessionActionsBound = false;
let historyWatchBound = false;
let repeatRestored = false;

// the repeat mode is the listener's own setting: kept in this browser, so it is still on after a reload. Written
// only by this device's own choice (cycleRepeat / setRepeat), never by a Nafyn Unity session picked up from
// another device (restoreSession). Shuffle has nothing to keep: on the web it reorders the queue once.
const REPEAT_STORAGE_KEY = "nafyn.player.repeat";

function readStoredRepeat(): RepeatMode | null {
    try {
        const value = localStorage.getItem(REPEAT_STORAGE_KEY);
        return value === "off" || value === "queue" || value === "track" ? value : null;
    } catch {
        return null; // storage blocked (private mode, site data off)
    }
}

function storeRepeat(mode: RepeatMode): void {
    if (!import.meta.client) return;
    try {
        localStorage.setItem(REPEAT_STORAGE_KEY, mode);
    } catch {
        // nothing to keep it in: it lasts as long as the page
    }
}

// wires OS/lock-screen/hardware media keys (play, pause, previous, next, scrub) to the player; only needs to run once since every usePlayer() call shares the same underlying state
function bindMediaSessionActions(actions: { togglePlay: () => void; next: () => void; prev: () => void; seek: (time: number) => void }) {
    if (!import.meta.client || mediaSessionActionsBound || !("mediaSession" in navigator)) return;
    mediaSessionActionsBound = true;

    navigator.mediaSession.setActionHandler("play", () => actions.togglePlay());
    navigator.mediaSession.setActionHandler("pause", () => actions.togglePlay());
    navigator.mediaSession.setActionHandler("previoustrack", () => actions.prev());
    navigator.mediaSession.setActionHandler("nexttrack", () => actions.next());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") actions.seek(details.seekTime);
    });
}

export const usePlayer = () => {
    const state = useState<PlayerState>("player", () => ({
        queue: [],
        currentIndex: -1,
        history: [],
        isPlaying: false,
        isLoading: false,
        currentTime: 0,
        duration: 0,
        volume: 1,
        muted: false,
        repeat: "off"
    }));
    // client only: a module-level ref would otherwise leak one request's state into the next during SSR
    if (import.meta.client) playbackSettings ??= usePlaybackSettings();

    // once per page load, after hydration: the server rendered "off", and changing it before the page hydrates
    // would leave the repeat button's markup out of step
    if (import.meta.client && !repeatRestored) {
        repeatRestored = true;
        onNuxtReady(() => {
            const stored = readStoredRepeat();
            if (stored) state.value.repeat = stored;
        });
    }

    // turning "Listening history" off drops the history already shown, not just what would come next
    if (import.meta.client && !historyWatchBound) {
        historyWatchBound = true;
        const historyEnabled = useHistoryEnabled();
        // detached: bound once for the app's lifetime, not torn down with whichever component got here first
        effectScope(true).run(() => {
            watch(historyEnabled, (enabled) => {
                if (!enabled && getHistoryState() === "disabled") state.value.history = [];
            });
        });
    }

    const currentTrack = computed(() => state.value.currentIndex >= 0 ? state.value.queue[state.value.currentIndex] ?? null : null);

    const hasNext = computed(() => state.value.repeat === "queue" ? state.value.queue.length > 1 : state.value.currentIndex < state.value.queue.length - 1 || state.value.repeat == "track");
    const hasPrev = computed(() => state.value.repeat === "queue" ? state.value.queue.length > 1 : state.value.currentIndex > 0);

    // plays `track` immediately; if `queue` is given it replaces the whole queue (e.g. "play this track from this list"), otherwise the track is appended and jumped to.
    // `context` records where playback was started from (a track list, an album, a playlist) into "recently played" -
    // omit it for internal/derived plays (queue navigation, repeat, etc.) that don't represent a fresh "play this" action.
    // `options.shuffled`: `queue` is a freshly shuffled source ("Shuffle"), so the songs already heard from it go behind
    // the current one and playback starts on one that was not (`track` is ignored).
    function play(track: MediaRow, queue?: MediaRow[], context?: PlayContext, options?: PlayOptions) {
        if (queue) enterSource(queue, context);
        if (queue && options?.shuffled) {
            const arranged = arrangeShuffled(queue, playedIds);
            playedIds = arranged.played;
            state.value.queue = arranged.queue;
            state.value.currentIndex = arranged.start;
        } else if (queue) {
            // a copy: the caller's array may be a list that goes on growing (or is edited) on its page
            state.value.queue = [...queue];
            state.value.currentIndex = queue.findIndex(t => t.id === track.id);
        } else {
            const existing = state.value.queue.findIndex(t => t.id === track.id);
            if (existing >= 0) {
                state.value.currentIndex = existing;
            } else {
                state.value.queue.push(track);
                state.value.currentIndex = state.value.queue.length - 1;
            }
        }
        // remembered for the whole queue, so a track reached by pressing Next is still attributed to the
        // album or playlist the user started from
        currentContext = context ?? null;

        loadCurrent(state.value, true);
        if (context) recordRecentlyPlayed(context);
    }

    function togglePlay() {
        if (!import.meta.client || !currentTrack.value) return;
        const el = getAudioEl(state.value);
        if (el.paused) {
            resumeAudioContext();
            el.play().catch(() => {});
        } else {
            finishCrossfade();
            el.pause();
        }
    }

    function next() {
        if (state.value.repeat == "track") {
            // restarting the same track on purpose is a new listen, not a continuation of the old one
            const track = currentTrack.value;
            endSegment("skipped");
            if (track) startSegment(track);
            seek(0);
        } else {
            goToOffset(state.value, 1);
        }
    }

    // scrubs back to 0 if we're more than 3s into the track (standard "previous button" behavior), otherwise goes to the previous track
    function prev() {
        if (!import.meta.client) return;
        const el = getAudioEl(state.value);
        if (el.currentTime > 3) {
            // same as next()-under-repeat: the user is deliberately hearing it again
            const track = currentTrack.value;
            endSegment("skipped");
            if (track) startSegment(track);
            finishCrossfade();
            el.currentTime = 0;
            return;
        }
        if (!goToOffset(state.value, -1)) {
            finishCrossfade();
            el.currentTime = 0;
        }
    }

    // off -> queue (loop the whole queue) -> track (loop the current song) -> off
    function cycleRepeat() {
        state.value.repeat = state.value.repeat === "off" ? "queue" : state.value.repeat === "queue" ? "track" : "off";
        storeRepeat(state.value.repeat);
    }

    // reorders what plays after the current track, at random; songs already heard from this source go behind the
    // current one instead of being shuffled back in, and the history stays as it is
    function shuffleQueue() {
        const s = state.value;
        const shuffled = shuffleUpcoming(s.queue, s.currentIndex, playedIds);
        s.queue = shuffled.queue;
        s.currentIndex = shuffled.currentIndex;
    }

    function setRepeat(mode: RepeatMode) {
        state.value.repeat = mode;
        storeRepeat(mode);
    }

    function seek(time: number) {
        if (!import.meta.client) return;
        finishCrossfade();
        getAudioEl(state.value).currentTime = time;
    }

    function setVolume(volume: number) {
        const newVol = Math.min(1.0, Math.max(volume, 0.0));
        state.value.volume = newVol;
        state.value.muted = newVol === 0;
        if (import.meta.client) {
            for (const deck of getDecks(state.value)) deck.el.volume = newVol / 5;
        }
    }

    function toggleMute() {
        state.value.muted = !state.value.muted;
        if (import.meta.client) {
            for (const deck of getDecks(state.value)) deck.el.muted = state.value.muted;
        }
    }

    // "next" puts the track at the very start of the queue (right after the current one), "end" after
    // everything already queued. With nothing playing, it simply starts playing.
    function addToQueue(track: MediaRow, position: QueuePosition = "end") {
        const s = state.value;
        playedIds = playedIds.filter((id) => id !== track.id); // asked for again
        if (s.currentIndex === -1) {
            s.queue = [track];
            skipToIndex(s, 0);
            return;
        }
        if (position === "next") s.queue.splice(upcomingStart(s), 0, track);
        else s.queue.push(track);
    }

    // `index` is an index into state.queue and `trackId` the track the caller saw there; only upcoming tracks
    // can be removed (the current one is not part of the queue)
    function removeFromQueue(index: number, trackId: string) {
        const s = state.value;
        const at = resolveUpcomingIndex(s, index, trackId);
        if (at !== -1) s.queue.splice(at, 1);
    }

    // drag-and-drop reorder within the upcoming tracks; `to` is the index the track should end up at
    function moveInQueue(from: number, to: number, trackId: string) {
        const s = state.value;
        const at = resolveUpcomingIndex(s, from, trackId);
        if (at === -1) return;
        const target = Math.min(Math.max(to, upcomingStart(s)), s.queue.length - 1);
        if (target === at) return;
        const [track] = s.queue.splice(at, 1);
        s.queue.splice(target, 0, track!);
    }

    function playFromQueue(index: number) {
        skipToIndex(state.value, index);
    }

    // plays a history entry in place of the current track, leaving both the queue and the history untouched:
    // the entry is slotted in right before the upcoming tracks, and nothing involved gets recorded
    function playFromHistory(index: number, trackId: string) {
        const s = state.value;
        const track = s.history[index]?.id === trackId ? s.history[index] : s.history.findLast((t) => t.id === trackId);
        if (!track) return;

        const at = upcomingStart(s);
        s.queue.splice(at, 0, track);
        s.currentIndex = at;
        loadedTrackExempt = true; // the track being interrupted
        loadCurrent(s, true);
        loadedTrackExempt = true; // the history entry itself, once it's left
    }

    function clearHistory() {
        state.value.history = [];
    }

    // Nafyn Unity: picks up another device's session when this one becomes master. Nothing this device had
    // loaded before is recorded - the history carried over is the one that counts.
    function restoreSession(snapshot: PlayerState) {
        const s = state.value;
        const track = snapshot.queue[snapshot.currentIndex];
        if (!track) return;

        s.queue = [...snapshot.queue];
        s.currentIndex = snapshot.currentIndex;
        s.repeat = snapshot.repeat;
        s.history = [...(snapshot.history ?? [])];
        currentContext = null;
        loadedTrackExempt = true;
        // another device's session: what it heard is not carried over
        playedIds = [];
        enterSource(s.queue);
        loadCurrent(s, snapshot.isPlaying);
        seek(snapshot.currentTime);
    }

    bindMediaSessionActions({ togglePlay, next, prev, seek });
    bindPlayTracking();

    return {
        state,
        currentTrack,
        hasNext,
        hasPrev,
        play,
        togglePlay,
        stop: () => stop(state.value),
        next,
        prev,
        seek,
        setVolume,
        toggleMute,
        addToQueue,
        removeFromQueue,
        moveInQueue,
        playFromQueue,
        playFromHistory,
        clearHistory,
        restoreSession,
        cycleRepeat,
        shuffleQueue,
        setRepeat
    };
}
