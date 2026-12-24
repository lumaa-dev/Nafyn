import { describe, expect, test } from "bun:test";
import { arrangeShuffled, shuffleUpcoming } from "../../app/utils/shuffle";

const tracks = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (queue: { id: string }[]) => queue.map((t) => t.id);

describe("arrangeShuffled", () => {
    test("puts the heard songs behind the start, in the order they were heard", () => {
        const { queue, start } = arrangeShuffled(tracks("d", "a", "c", "b"), ["b", "a"]);
        expect(ids(queue)).toEqual(["b", "a", "d", "c"]);
        expect(start).toBe(2);
    });

    test("keeps one copy of each song", () => {
        expect(ids(arrangeShuffled(tracks("a", "b", "a"), []).queue)).toEqual(["a", "b"]);
    });

    test("starts over once every song was heard", () => {
        expect(arrangeShuffled(tracks("b", "a"), ["a", "b"])).toEqual({ queue: tracks("b", "a"), start: 0, played: [] });
    });
});

describe("shuffleUpcoming", () => {
    test("moves heard songs behind the current one instead of shuffling them back in", () => {
        // played a, b, c, then went back to a
        const result = shuffleUpcoming(tracks("a", "b", "c", "d", "e"), 0, ["b", "c", "a"]);
        expect(ids(result.queue).slice(0, 3)).toEqual(["b", "c", "a"]);
        expect(result.currentIndex).toBe(2);
        expect(ids(result.queue).slice(3).sort()).toEqual(["d", "e"]);
    });

    test("does not queue a second copy of the current song", () => {
        const result = shuffleUpcoming(tracks("a", "b", "a"), 0, ["a"]);
        expect(ids(result.queue)).toEqual(["a", "a", "b"]);
        expect(result.currentIndex).toBe(1);
    });
});
