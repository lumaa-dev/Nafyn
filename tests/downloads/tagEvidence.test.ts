import { describe, expect, test } from "bun:test";
import { judgeTags } from "../../server/utils/tagEvidence";

describe("judgeTags", () => {
    const target = { title: "Numéro", artistName: "Anyme023", artistAliases: [] as string[] };

    test("a file with no tags is neither vouched for nor contradicted", () => {
        expect(judgeTags({}, target).conflict).toBeNull();
        expect(judgeTags({ title: "", artist: "  " }, target).conflict).toBeNull();
    });

    test("the right title and artist", () => {
        expect(judgeTags({ title: "Numéro", artist: "Anyme023" }, target).conflict).toBeNull();
        expect(judgeTags({ title: "Numero (feat. Someone)", artist: "Anyme023, Someone" }, target).conflict).toBeNull();
    });

    test("another artist's song of that name, another song by the artist", () => {
        expect(judgeTags({ title: "Numéro", artist: "Some Other Band" }, target).conflict).toBe("artist");
        expect(judgeTags({ title: "Intro", artist: "Anyme023" }, target).conflict).toBe("title");
    });

    test("the right words in the wrong version", () => {
        expect(judgeTags({ title: "Numéro (Live)", artist: "Anyme023" }, target).conflict).toBe("version");
        expect(judgeTags({ title: "Numéro (Live)", artist: "Anyme023" }, { ...target, disambiguation: "live, 2020" }).conflict).toBeNull();
    });

    test("a tag in another script says nothing: 방탄소년단 may be BTS", () => {
        const bts = { title: "작은 것들을 위한 시 (Boy With Luv)", artistName: "BTS", artistAliases: [] as string[] };
        expect(judgeTags({ title: "Boy With Luv (feat. Halsey)", artist: "방탄소년단" }, bts).conflict).toBeNull();
        expect(judgeTags({ title: "Boy With Luv (Japanese ver.)", artist: "BTS" }, bts).conflict).toBe("version");
        expect(judgeTags({ title: "Dynamite", artist: "BTS" }, bts).conflict).toBe("title");
    });
});
