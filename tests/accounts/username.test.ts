import { describe, expect, test } from "bun:test";
import { NEW_USERNAME_RE } from "../../server/utils/validation";

describe("new usernames", () => {
	test("lowercase letters, digits, _ and . only", () => {
		for (const ok of ["lumaa", "a.b_c9", "user_01", "abc"]) expect(NEW_USERNAME_RE.test(ok)).toBe(true);
		for (const bad of ["Lumaa", "UPPER", "a-b", "ab", "a".repeat(21), "sp ace", "émile", "a@b"]) expect(NEW_USERNAME_RE.test(bad)).toBe(false);
	});
});
