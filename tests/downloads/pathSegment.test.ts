import { describe, expect, test } from "bun:test";
import { sanitizePathSegment } from "../../server/utils/pathSegment";

describe("sanitizePathSegment", () => {
    test("a long CJK title fits the 255-byte limit of a filename", () => {
        const title = "あ".repeat(120);
        const segment = sanitizePathSegment(title);
        expect(Buffer.byteLength(segment, "utf8")).toBeLessThanOrEqual(200);
        expect(Buffer.byteLength(`${segment} (99).flac`, "utf8")).toBeLessThanOrEqual(255);
    });

    test("never cuts an astral character and drops what is not valid UTF-8", () => {
        const segment = sanitizePathSegment(`${"𠮷".repeat(80)}\ud800\ufffd`);
        expect(segment.isWellFormed()).toBe(true);
        expect(segment).not.toContain("�");
    });

    test("composed, no separators, no leading or trailing dots", () => {
        expect(sanitizePathSegment("한국어".normalize("NFD"))).toBe("한국어");
        expect(sanitizePathSegment("../a/b: c?...")).toBe("ab c");
        expect(sanitizePathSegment("..")).toBe("Unknown");
    });
});
