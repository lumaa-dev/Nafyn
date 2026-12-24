import { describe, expect, test } from "bun:test";
import { isLibrarySort, likePattern, searchWords } from "../../server/utils/libraryList";

describe("library list query", () => {
	test("only the four sorts exist", () => {
		for (const sort of ["added", "title", "artist", "released"]) expect(isLibrarySort(sort)).toBe(true);
		for (const sort of ["", "name", "ADDED", undefined, 3]) expect(isLibrarySort(sort)).toBe(false);
	});

	test("search words are split, lowercased, deduplicated and capped", () => {
		expect(searchWords("  The   Strokes the ")).toEqual(["the", "strokes"]);
		expect(searchWords(undefined)).toEqual([]);
		expect(searchWords(Array.from({ length: 30 }, (_, i) => `w${i}`).join(" "))).toHaveLength(8);
	});

	test("LIKE wildcards in the text match themselves", () => {
		expect(likePattern("100%")).toBe("%100\\%%");
		expect(likePattern("a_b\\c")).toBe("%a\\_b\\\\c%");
	});
});
