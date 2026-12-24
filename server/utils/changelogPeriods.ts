// How the changelog (server/data/changelog.json, Settings -> Changelog) groups commits into entries. Pure: no
// Nitro auto-imports, so tests/meta/changelog.test.ts runs it and scripts/changelog.ts uses it.
//
//  - one entry per day, except that days with only a few commits (fewer than FEW_COMMITS, all three projects
//    together) are joined to the next ones into a period ("December 4-7") until it holds FEW_COMMITS or more;
//  - a period never spans two months: a new month starts a new entry;
//  - a commit that only touches files people never see (README, LICENSE, .github/, the guidelines and agent
//    notes) is not a change to the service and is left out.

export const FEW_COMMITS = 10;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// files that are about the repository, not about Nafyn
const NOT_THE_SERVICE = [/^README(\..*)?$/i, /^LICENSE(\..*)?$/i, /^\.github\//, /^CLAUDE\.md$/, /^AGENTS\.md$/, /^DESIGN\.md$/, /^\.gitignore$/, /(^|\/)README(\..*)?$/i];

export function touchesTheService(files: readonly string[]): boolean {
    return files.some((file) => !NOT_THE_SERVICE.some((pattern) => pattern.test(file)));
}

export interface DatedCommit {
    /** YYYY-MM-DD, in the committer's own calendar */
    day: string,
    project: "nafyn" | "ios" | "android",
    subject: string
}

export interface Period {
    start: string,
    end: string,
    label: string,
    commits: DatedCommit[]
}

export function periodLabel(start: string, end: string): string {
    const [, month, startDay] = start.split("-").map(Number) as [number, number, number];
    const endDay = Number(end.split("-")[2]);
    const name = MONTHS[month - 1]!;
    return start === end ? `${name} ${startDay}` : `${name} ${startDay}-${endDay}`;
}

/** Oldest period first. */
export function groupIntoPeriods(commits: readonly DatedCommit[]): Period[] {
    const byDay = new Map<string, DatedCommit[]>();
    for (const commit of [...commits].sort((a, b) => a.day.localeCompare(b.day))) {
        byDay.set(commit.day, [...(byDay.get(commit.day) ?? []), commit]);
    }

    const periods: Period[] = [];
    let open: Period | null = null;
    const close = () => {
        if (open) periods.push({ ...open, label: periodLabel(open.start, open.end) });
        open = null;
    };

    for (const [day, dayCommits] of byDay) {
        if (dayCommits.length >= FEW_COMMITS) {
            close();
            periods.push({ start: day, end: day, label: periodLabel(day, day), commits: dayCommits });
            continue;
        }
        const current = open as Period | null;
        if (current && (current.start.slice(0, 7) !== day.slice(0, 7) || current.commits.length >= FEW_COMMITS)) close();
        const still = open as Period | null;
        if (still) {
            still.end = day;
            still.commits.push(...dayCommits);
        } else {
            open = { start: day, end: day, label: "", commits: [...dayCommits] };
        }
    }
    close();
    return periods;
}
