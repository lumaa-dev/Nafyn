import { describe, expect, test } from "bun:test";
import { groupIntoPeriods, periodLabel, touchesTheService, type DatedCommit } from "../../server/utils/changelogPeriods";
import changelog from "../../server/data/changelog.json";

const commits = (day: string, count: number, project: DatedCommit["project"] = "nafyn"): DatedCommit[] =>
    Array.from({ length: count }, (_, i) => ({ day, project, subject: `${day} #${i}` }));

describe("changelog periods", () => {
    test("labels read as dates, without the time", () => {
        expect(periodLabel("2026-12-07", "2026-12-07")).toBe("December 7");
        expect(periodLabel("2026-12-07", "2026-12-08")).toBe("December 7-8");
    });

    test("days with a few commits are joined into a period", () => {
        const periods = groupIntoPeriods([...commits("2026-12-04", 5), ...commits("2026-12-07", 2)]);
        expect(periods.map((p) => p.label)).toEqual(["December 4-7"]);
        expect(periods[0]!.commits).toHaveLength(7);
    });

    test("a busy day is an entry of its own", () => {
        const periods = groupIntoPeriods([...commits("2026-12-01", 2), ...commits("2026-12-02", 12), ...commits("2026-12-03", 1)]);
        expect(periods.map((p) => p.label)).toEqual(["December 1", "December 2", "December 3"]);
    });

    test("a period closes once it holds enough, and never spans two months", () => {
        expect(groupIntoPeriods([...commits("2026-12-01", 6), ...commits("2026-12-02", 6), ...commits("2026-12-03", 3)]).map((p) => p.label))
            .toEqual(["December 1-2", "December 3"]);
        expect(groupIntoPeriods([...commits("2026-11-30", 2), ...commits("2026-12-01", 2)]).map((p) => p.label))
            .toEqual(["November 30", "December 1"]);
    });

    test("the three projects count together", () => {
        const periods = groupIntoPeriods([...commits("2026-12-05", 4, "ios"), ...commits("2026-12-05", 4, "android"), ...commits("2026-12-05", 4)]);
        expect(periods.map((p) => p.label)).toEqual(["December 5"]);
    });

    test("README, LICENSE and workflow-only commits are not changes to Nafyn", () => {
        expect(touchesTheService(["README.md"])).toBe(false);
        expect(touchesTheService(["LICENSE", ".github/workflows/docker.yml"])).toBe(false);
        expect(touchesTheService(["README.md", "server/core/db.ts"])).toBe(true);
    });

    test("the shipped changelog follows the same rules", () => {
        for (const entry of changelog.entries) {
            expect(entry.label).toBe(periodLabel(entry.start, entry.end));
            expect(entry.start.slice(0, 7)).toBe(entry.end.slice(0, 7));
            expect(entry.changes.length).toBeGreaterThan(0);
            for (const change of entry.changes) expect(["nafyn", "ios", "android"]).toContain(change.platform);
        }
    });
});
