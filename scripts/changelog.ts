// Lists the commits the changelog (server/data/changelog.json, Settings -> Changelog) has to describe, grouped
// into its entries by the same rules (server/utils/changelogPeriods.ts): every commit after the base commits
// recorded in changelog.json, in Nafyn, NafynApp (iOS) and NafynAndroid, minus those touching only README,
// LICENSE, .github/... The entries themselves are written by hand from this, for people - commit subjects are not.
//
//   bun scripts/changelog.ts [--ios <path>] [--android <path>]
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import changelog from "../server/data/changelog.json";
import { groupIntoPeriods, touchesTheService, type DatedCommit } from "../server/utils/changelogPeriods";

function option(name: string, fallback: string): string {
    const index = process.argv.indexOf(name);
    return index >= 0 && process.argv[index + 1] ? process.argv[index + 1]! : fallback;
}

const repositories: { project: DatedCommit["project"], path: string, base: string }[] = [
    { project: "nafyn", path: process.cwd(), base: changelog.baseCommits.nafyn },
    { project: "ios", path: option("--ios", "/Users/lumaa/Documents/XCode Apps/NafynApp"), base: changelog.baseCommits.ios },
    { project: "android", path: option("--android", "/Users/lumaa/Documents/Android_Apps/NafynAndroid"), base: changelog.baseCommits.android }
];

function git(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const commits: DatedCommit[] = [];
for (const repository of repositories) {
    if (!existsSync(repository.path)) {
        console.warn(`${repository.project}: ${repository.path} not found, skipped`);
        continue;
    }
    const log = git(repository.path, ["log", "--reverse", "--date=short", "--format=%H%x09%ad%x09%s", `${repository.base}..HEAD`]).trim();
    for (const line of log ? log.split("\n") : []) {
        const [hash, day, subject] = line.split("\t") as [string, string, string];
        const files = git(repository.path, ["show", "--name-only", "--format=", hash]).split("\n").filter(Boolean);
        if (!touchesTheService(files)) continue;
        commits.push({ day, project: repository.project, subject: `${hash.slice(0, 7)} ${subject}` });
    }
}

for (const period of groupIntoPeriods(commits).reverse()) {
    console.log(`\n${period.label} (${period.start} .. ${period.end}, ${period.commits.length} commits)`);
    for (const commit of period.commits) console.log(`  [${commit.project}] ${commit.subject}`);
}
if (commits.length === 0) console.log("No commits after the base commits.");
