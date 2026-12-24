// `?page=&limit=`, and the `?offset=` that released clients send instead of a page
import { describe, expect, test } from "bun:test";
import { paginated, parsePagination } from "../../server/utils/pagination";

function parse(query: Record<string, string>) {
    (globalThis as { getQuery?: unknown }).getQuery = () => query;
    return parsePagination({} as never);
}

describe("pagination", () => {
    test("a page, or the rows to skip", () => {
        expect(parse({ page: "3", limit: "20" })).toEqual({ page: 3, limit: 20, offset: 40 });
        expect(parse({ offset: "40", limit: "20" })).toEqual({ page: 3, limit: 20, offset: 40 });
        // a page wins: it is what this server documents
        expect(parse({ page: "2", offset: "90", limit: "20" }).offset).toBe(20);
        expect(parse({ offset: "-5" }).offset).toBe(0);
    });

    test("hasMore follows the rows skipped, on a page boundary or not", () => {
        expect(paginated([], 50, parse({ offset: "35", limit: "20" })).hasMore).toBe(false);
        expect(paginated([], 56, parse({ offset: "35", limit: "20" })).hasMore).toBe(true);
    });
});
