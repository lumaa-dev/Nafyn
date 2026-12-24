import { describe, expect, test } from "bun:test";
import { escapeLucene, luceneBoosted, luceneQuote, luceneTerms } from "../../server/utils/musicbrainzRepository";

describe("Lucene escaping", () => {
    test("every special character is escaped", () => {
        expect(escapeLucene('AC/DC (live) [x] {y} + - ! ^ ~ * ? : \\ "q" && ||')).toBe('AC\\/DC \\(live\\) \\[x\\] \\{y\\} \\+ \\- \\! \\^ \\~ \\* \\? \\: \\\\ \\"q\\" \\&\\& \\|\\|');
    });

    test("phrases only need quote and backslash escaped", () => {
        expect(luceneQuote('say "hi" (now)')).toBe('"say \\"hi\\" (now)"');
        expect(luceneQuote("a\\b")).toBe('"a\\\\b"');
    });

    test("terms are required individually", () => {
        expect(luceneTerms("rock (and) roll")).toBe("rock AND \\(and\\) AND roll");
    });

    test("operators typed as words are words", () => {
        expect(escapeLucene("NOT")).toBe("not");
    });

    test("the boosted query: phrase, all words, one-edit fallback", () => {
        expect(luceneBoosted("releasegroup", "quiet harbour"))
            .toBe('(releasegroup:"quiet harbour"^10 OR releasegroup:(quiet AND harbour)^5 OR releasegroup:(quiet~1 AND harbour~1))');
        expect(luceneBoosted("artist", "u2", { fuzzy: false })).toBe('(artist:"u2"^10 OR artist:(u2)^5)');
    });
});
