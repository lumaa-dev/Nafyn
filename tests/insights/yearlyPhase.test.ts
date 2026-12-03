import { describe, expect, test } from "bun:test";
import { monthIdentifier, yearlyPhase, yearlyUnlockDay } from "../../app/utils/yearlyInsights";

describe("yearlyPhase", () => {
    test("the current year stays hidden until November", () => {
        expect(yearlyPhase(2026, new Date(2026, 0, 1))).toBe("hidden");
        expect(yearlyPhase(2026, new Date(2026, 9, 31, 23, 59, 59))).toBe("hidden");
    });

    test("November 1st starts the countdown, December 1st opens the year", () => {
        expect(yearlyPhase(2026, new Date(2026, 10, 1, 0, 0, 0))).toBe("countdown");
        expect(yearlyPhase(2026, new Date(2026, 10, 30, 23, 59, 59))).toBe("countdown");
        expect(yearlyPhase(2026, new Date(2026, 11, 1, 0, 0, 0))).toBe("open");
        expect(yearlyPhase(2026, new Date(2026, 11, 31))).toBe("open");
    });

    test("past years are always open, future years never offered", () => {
        expect(yearlyPhase(2025, new Date(2026, 2, 3))).toBe("open");
        expect(yearlyPhase(2027, new Date(2026, 11, 31))).toBe("hidden");
    });
});

describe("helpers", () => {
    test("unlock day and month identifier", () => {
        expect(yearlyUnlockDay(2026)).toBe("2026-12-01");
        expect(monthIdentifier(new Date(2026, 2, 9))).toBe("2026-03");
    });
});
