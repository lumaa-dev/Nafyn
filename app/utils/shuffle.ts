// Shuffle never brings back what was already heard from the same source (the album, playlist or list the queue
// was started from). Pure, so it runs under `bun test`. The listening history plays no part here.

export interface Arranged<T> {
    queue: T[];
    /** where playback starts: the first song not heard yet */
    start: number;
    /** what still counts as heard: emptied once every song had been, so the source starts over */
    played: string[];
}

// the queue of a "Shuffle": `shuffled` (already in random order) with each song once, the heard ones first, in the
// order they were heard
export function arrangeShuffled<T extends { id: string }>(shuffled: T[], played: string[]): Arranged<T> {
    const byId = new Map<string, T>();
    for (const track of shuffled) if (!byId.has(track.id)) byId.set(track.id, track);

    const heard = played.flatMap((id) => byId.get(id) ?? []);
    const heardIds = new Set(heard.map((t) => t.id));
    const rest = [...byId.values()].filter((t) => !heardIds.has(t.id));
    if (rest.length === 0) return { queue: [...byId.values()], start: 0, played: [] };
    return { queue: [...heard, ...rest], start: heard.length, played };
}

// reorders what plays after the current song, once, at random (Fisher-Yates). Songs already heard (and second
// copies) are not shuffled back in: they go behind the current song.
export function shuffleUpcoming<T extends { id: string }>(queue: T[], currentIndex: number, played: string[], random: () => number = Math.random): { queue: T[], currentIndex: number } {
    const current = queue[currentIndex];
    if (!current) return { queue, currentIndex };

    const seen = new Set(played);
    seen.add(current.id);
    const fresh: T[] = [];
    const stale: T[] = [];
    for (const track of queue.slice(currentIndex + 1)) {
        (seen.has(track.id) ? stale : fresh).push(track);
        seen.add(track.id);
    }
    for (let i = fresh.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [fresh[i], fresh[j]] = [fresh[j]!, fresh[i]!];
    }

    const behind = [...queue.slice(0, currentIndex), ...stale];
    return { queue: [...behind, current, ...fresh], currentIndex: behind.length };
}
