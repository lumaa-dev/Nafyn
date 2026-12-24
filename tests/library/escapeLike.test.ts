import { describe, expect, test } from "bun:test";
import { escapeLike } from "../../server/utils/ids";

describe("escapeLike", () => {
    test("wildcards and the escape character itself are escaped with '!'", () => {
        expect(escapeLike("100%_done!")).toBe("100!%!_done!!");
        expect(escapeLike("plain")).toBe("plain");
    });
});
