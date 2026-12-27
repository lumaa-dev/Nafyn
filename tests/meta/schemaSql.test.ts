import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const CORE = join(import.meta.dir, "../../server/core");

// Db.exec() cuts its text on every ";", comments included: one inside a "--" line stops the server from booting
describe("SQL comments of the schema", () => {
    test("none holds a semicolon", () => {
        const files = readdirSync(CORE).filter((name) => name.endsWith(".ts"));
        const comments = files.flatMap((name) => readFileSync(join(CORE, name), "utf8").split("\n")
            .filter((line) => /^\s*-- /.test(line))
            .map((line) => `${name}: ${line.trim()}`));
        expect(comments.length).toBeGreaterThan(10);
        expect(comments.filter((line) => line.includes(";"))).toEqual([]);
    });
});
