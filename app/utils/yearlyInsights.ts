// When a year's yearly insights (the "Your Music Year" package) may be shown.
//
// A year that is still being listened to is not a recap yet, so the current year's yearly view stays hidden
// until December 1st; from November 1st it shows a countdown to that day in place of the numbers. Past years
// are always open. The same rule, with the same dates, is on iOS (`InsightsFormat.yearlyPhase`) and Android
// (`yearlyPhase` in `Insights.kt`): the dates are the viewer's own local calendar, like a release countdown.

/** `hidden`: not offered at all; `countdown`: offered, but only a countdown inside; `open`: the real thing */
export type YearlyPhase = "hidden" | "countdown" | "open";

/** November, 0-based like `Date.getMonth()` */
export const YEARLY_COUNTDOWN_MONTH = 10;
/** December, 0-based */
export const YEARLY_UNLOCK_MONTH = 11;

export function yearlyPhase(year: number, now: Date = new Date()): YearlyPhase {
    const current = now.getFullYear();
    if (year < current) return "open";
    if (year > current) return "hidden";

    const month = now.getMonth();
    if (month >= YEARLY_UNLOCK_MONTH) return "open";
    if (month >= YEARLY_COUNTDOWN_MONTH) return "countdown";
    return "hidden";
}

/** The calendar day the year opens, as the `YYYY-MM-DD` string `ReleaseCountdown` takes (local midnight). */
export function yearlyUnlockDay(year: number): string {
    return `${String(year).padStart(4, "0")}-${String(YEARLY_UNLOCK_MONTH + 1).padStart(2, "0")}-01`;
}

/** `YYYY-MM` of a date, in the viewer's own zone. */
export function monthIdentifier(date: Date): string {
    return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
