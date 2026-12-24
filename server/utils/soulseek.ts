// thin HTTP client for a self-hosted slskd instance (https://github.com/slskd/slskd), kept as anonymous as
// the protocol allows:
// - what gets shared back to the Soulseek network is entirely slskd's own configuration, outside this app's control
// - credentials only ever come from server-side env, never logged or echoed back to callers
//
// slskd's REST API can drive searches and downloads, but has no endpoint that streams a finished download's
// bytes back over HTTP - it expects the caller to read the file straight off disk (same pattern used by
// Sonarr/Lidarr-style integrations). `SOULSEEK_DOWNLOADS_PATH` must point at a local, readable mount of slskd's
// own downloads directory (e.g. an SMB/NFS share) so the last step of a download - copying the finished file
// into this app's own storage - can actually happen.

import { randomUUID } from "node:crypto";
import { copyFile, rm, rmdir } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { ensureDir } from "./ensureDir";
import { soulseekQueryText } from "./soulseekText";
import { cancellableDelay } from "./requestCancel";
import { discardBody } from "./upstreamBody";

export interface SlskSearchResult {
    user: string,
    file: string,
    size: number,
    slots: boolean,
    bitrate?: number,
    // seconds, as the peer reports it - one of what soulseekRank.ts ranks the candidates by
    length?: number,
    speed?: number,
    // uploads the peer has queued ahead of us; a peer with a long queue (or no free slot) may never start
    queueLength?: number
}

// how long a transfer is allowed to sit at 0 bytes (queued/remotely-queued) before we give up on that peer
const STALL_TIMEOUT_MS = 60_000;
// once bytes have started flowing, a transfer that then makes no progress for this long is abandoned too -
// STALL_TIMEOUT_MS alone only covers the queued-at-0-bytes case, so a peer that sent one byte and went quiet
// (or a transfer slskd stopped reporting on) used to keep this request polling forever
const NO_PROGRESS_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_CONSECUTIVE_POLL_FAILURES = 60;

// an slskd that hangs must not hold the pipeline (one download at a time, instance-wide). It answers a read at once,
// but an enqueue only once the peer has answered it.
const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 120_000;

export interface DownloadProgress {
    bytesDownloaded: number,
    totalBytes: number,
    speedBytesPerSec: number,
    etaSeconds: number | null
}

interface SlskdConfig {
    host: string,
    username: string,
    password: string,
    downloadsPath: string
}

function getConfig(): SlskdConfig {
    const config = useRuntimeConfig();
    if (!config.soulseekHost || !config.soulseekUsername || !config.soulseekPassword) {
        throw createError({ statusCode: 500, statusMessage: "Soulseek (slskd) connection is not configured" });
    }
    return {
        host: config.soulseekHost.replace(/\/+$/, ""),
        username: config.soulseekUsername,
        password: config.soulseekPassword,
        downloadsPath: config.soulseekDownloadsPath
    };
}

interface TokenState {
    token: string,
    expiresAtMs: number
}

let tokenState: TokenState | null = null;

async function getToken(): Promise<string> {
    const { host, username, password } = getConfig();

    if (tokenState && tokenState.expiresAtMs > Date.now() + 10_000) {
        return tokenState.token;
    }

    const res = await fetch(`${host}/api/v0/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(READ_TIMEOUT_MS)
    });

    if (!res.ok) {
        discardBody(res);
        throw new Error(`Failed to authenticate with slskd (status ${res.status})`);
    }

    const data = await res.json() as { token: string, expires: number };
    tokenState = { token: data.token, expiresAtMs: data.expires * 1000 };
    return tokenState.token;
}

// attaches the bearer token to every call, retries once after a fresh login on 401
async function slskdFetch(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const { host } = getConfig();
    const token = await getToken();

    const res = await fetch(`${host}${path}`, {
        signal: AbortSignal.timeout(init.method ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS),
        ...init,
        headers: {
            ...(init.body ? { "Content-Type": "application/json" } : {}),
            Authorization: `Bearer ${token}`,
            ...init.headers
        }
    });

    // every caller only looks at the status of a failed answer
    if (!res.ok) discardBody(res);

    if (res.status === 401 && retry) {
        tokenState = null;
        return slskdFetch(path, init, false);
    }

    return res;
}

interface SlskdFile {
    filename: string,
    size: number,
    bitRate?: number,
    length?: number
}

interface SlskdResponse {
    username: string,
    hasFreeUploadSlot: boolean,
    uploadSpeed: number,
    queueLength?: number,
    files: SlskdFile[]
}

interface SlskdSearch {
    isComplete: boolean
}

// slskd flips `isComplete` as soon as its own search timeout elapses, but peer responses are aggregated
// asynchronously server-side and can still be getting written for a moment after that flag flips - fetching
// once, right on the heels of isComplete, can race that and read back zero (or too few) results even though
// slskd's own UI shows plenty a moment later. A transient fetch failure right after isComplete was also being
// swallowed into a silent empty array with no retry at all. Retry a few times with a short backoff instead of
// trusting either a failed fetch or a suspiciously-empty one on the first try.
async function fetchSearchResponses(id: string, attempts = 6): Promise<SlskdResponse[]> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        const res = await slskdFetch(`/api/v0/searches/${id}/responses`);
        if (res.ok) {
            const data = await res.json() as SlskdResponse[];
            if (data.length > 0 || attempt === attempts) return data;
        }
        await new Promise((resolve) => setTimeout(resolve, 750));
    }
    return [];
}

// Soulseek peers match search text against their shared filenames with plain substring/token matching,
// case-folded but not diacritic-folded - a query with accents ("Bénabar", "Dîner") simply never matches a
// peer's filename tagged/ripped without them (by far the common case), so a fully correct, high-result-count
// search can come back with zero hits every single time. `soulseekQueryText` folds Latin accents - and only
// those: hangul, kana and hanzi are kept whole (an NFD fold took 한 apart into jamo and が into か + a combining
// mark, which no filename contains) - and drops what is not valid in a request (see soulseekText.ts).
//
// Searches also go through one process-wide gate (at most NAFYN_SLSKD_MAX_CONCURRENT_SEARCHES at a time, started
// NAFYN_SLSKD_SEARCH_INTERVAL_MS apart): ten pipelines each firing their queries at once is the kind of burst the
// Soulseek server throttles, and a throttled search looks exactly like "nobody has this song".
export async function searchSoulseek(query: string, timeoutMs = 20000): Promise<SlskSearchResult[]> {
    const searchText = soulseekQueryText(query);
    if (!searchText) return [];

    const release = await acquireSearchSlot();
    try {
        return await runSearch(query, searchText, timeoutMs);
    } finally {
        release();
    }
}

const DEFAULT_MAX_CONCURRENT_SEARCHES = 3;
const DEFAULT_SEARCH_INTERVAL_MS = 1000;

function searchLimits(): { maxConcurrent: number, intervalMs: number } {
    const max = Number(process.env.NAFYN_SLSKD_MAX_CONCURRENT_SEARCHES);
    const interval = Number(process.env.NAFYN_SLSKD_SEARCH_INTERVAL_MS);
    return {
        maxConcurrent: Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_CONCURRENT_SEARCHES,
        intervalMs: Number.isFinite(interval) && interval >= 0 ? interval : DEFAULT_SEARCH_INTERVAL_MS
    };
}

let activeSearches = 0;
let nextSearchAt = 0;
const searchQueue: Array<() => void> = [];

// a semaphore (a finished search hands its slot straight to the next in line) plus a minimum spacing between starts
async function acquireSearchSlot(): Promise<() => void> {
    const { maxConcurrent, intervalMs } = searchLimits();
    if (activeSearches < maxConcurrent) {
        activeSearches++;
    } else {
        await new Promise<void>((resolve) => searchQueue.push(resolve));
    }

    const now = Date.now();
    const wait = nextSearchAt - now;
    nextSearchAt = Math.max(now, nextSearchAt) + intervalMs;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

    let released = false;
    return () => {
        if (released) return;
        released = true;
        const next = searchQueue.shift();
        if (next) next();
        else activeSearches--;
    };
}

async function runSearch(query: string, searchText: string, timeoutMs: number): Promise<SlskSearchResult[]> {
    const id = randomUUID();
    const startRes = await slskdFetch("/api/v0/searches", {
        method: "POST",
        // slskd's own timeout (ms) matched to how long we wait for it, instead of its 15 s default
        body: JSON.stringify({ id, searchText, searchTimeout: timeoutMs })
    });

    if (!startRes.ok) {
        throw new Error(`Failed to start Soulseek search (status ${startRes.status})`);
    }
    discardBody(startRes);

    const deadline = Date.now() + timeoutMs + 5000;
    while (Date.now() < deadline) {
        const stateRes = await slskdFetch(`/api/v0/searches/${id}`);
        if (stateRes.ok) {
            const state = await stateRes.json() as SlskdSearch;
            if (state.isComplete) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
    }

    const responses = await fetchSearchResponses(id);

    console.log(`[soulseek] ${responses.length} results for ${query} (${id})`);

    // slskdFetch(`/api/v0/searches/${id}`, { method: "DELETE" }).catch(() => {});

    return responses.flatMap((response) =>
        response.files.map((file) => ({
            user: response.username,
            file: file.filename,
            size: file.size,
            slots: response.hasFreeUploadSlot,
            bitrate: file.bitRate,
            length: file.length,
            speed: response.uploadSpeed,
            queueLength: response.queueLength
        }))
    );
}

interface SlskdTransfer {
    id: string,
    filename: string,
    size: number,
    state: string,
    bytesTransferred: number
}

interface SlskdEnqueueResponse {
    enqueued: SlskdTransfer[],
    failed: { filename: string, message: string }[]
}

interface SlskdFilesystemEntry {
    name: string,
    fullName: string,
    length?: number,
    files?: SlskdFilesystemEntry[]
}

// the same filename can reach us spelled two ways - composed or decomposed Unicode (a macOS peer, an SMB share
// that stores NFD), or in a different case - and the share is only as case/normalization-insensitive as the
// filesystem behind it
function comparableName(name: string): string {
    return name.normalize("NFC").toLowerCase();
}

function pathSegments(file: SlskdFilesystemEntry): string[] {
    return file.fullName.replace(/\\/g, "/").split("/").filter(Boolean);
}

// slskd's recursive listing flattens everything into the *root* entry's `files` array - each file's
// `fullName` already carries its path relative to the downloads root (subdirectory entries in `directories`
// are not populated), so a plain scan of `files` + splitting `fullName` is all that's needed.
//
// The name is matched as sent, then normalized (NFC, case). A name slskd had to alter to put it on disk
// (characters a filesystem refuses, a name a peer sent in a legacy code page) matches neither way, so as a last
// resort the one file of exactly this size and extension is taken - never when two files qualify.
function findInTree(entry: SlskdFilesystemEntry, name: string, size: number): string[] | null {
    const wanted = comparableName(name);
    const sameSize: SlskdFilesystemEntry[] = [];
    for (const file of entry.files ?? []) {
        if (Number(file.length) !== size) continue;
        if (file.name === name || comparableName(file.name) === wanted) return pathSegments(file);
        sameSize.push(file);
    }
    const extension = extname(name).toLowerCase();
    const candidates = sameSize.filter((file) => extname(file.name).toLowerCase() === extension);
    return candidates.length === 1 ? pathSegments(candidates[0]!) : null;
}

async function locateDownloadedFile(filename: string, size: number): Promise<string[] | null> {
    const res = await slskdFetch("/api/v0/files/downloads/directories?recursive=true");
    if (!res.ok) return null;

    const tree = await res.json() as SlskdFilesystemEntry | SlskdFilesystemEntry[];
    const roots = Array.isArray(tree) ? tree : [tree];

    for (const root of roots) {
        const found = findInTree(root, filename, size);
        if (found) return found;
    }
    return null;
}

// what a download has left behind in slskd so far, so that every way out of it - success, a failed or stalled
// transfer, a failed copy - can clean up exactly that and nothing else
interface DownloadTrace {
    transferId?: string,
    sourcePath?: string
}

// SECURITY: a path built from a listing slskd returned for a file whose name a remote Soulseek peer chose is
// copied from *and then deleted*. Refuse anything that doesn't resolve to somewhere inside the downloads
// directory (a `..` segment, an absolute fullName) rather than trust every link in that chain to have
// sanitized it - otherwise the rm() is an arbitrary-file delete.
function resolveInsideDownloads(downloadsPath: string, relativeSegments: string[]): string {
    const downloadsRoot = resolve(downloadsPath);
    const sourcePath = resolve(downloadsRoot, ...relativeSegments);
    if (relativeSegments.some((segment) => segment === "..") || !sourcePath.startsWith(downloadsRoot + sep)) {
        throw new Error("Soulseek reported a downloaded file outside the downloads directory, refusing to touch it");
    }
    return sourcePath;
}

// removes now-empty folders upwards from `dir`, stopping at the first one that still holds something and never
// touching the downloads root itself: slskd saves into an `<Artist - Album>` folder per download, which would
// otherwise pile up empty after every file we take out of it
async function pruneEmptyDirs(dir: string, downloadsRoot: string): Promise<void> {
    let current = resolve(dir);
    while (current.startsWith(downloadsRoot + sep)) {
        try {
            await rmdir(current);
        } catch {
            return;
        }
        current = dirname(current);
    }
}

async function removeTransferRecord(user: string, transferId: string): Promise<void> {
    await slskdFetch(`/api/v0/transfers/downloads/${encodeURIComponent(user)}/${transferId}?remove=true`, { method: "DELETE" }).then(discardBody, () => {});
}

// takes everything this download put in slskd out again: its transfer record, the finished file when there is one
// (a file that is wrong, unverifiable or merely failed to copy has no business staying on the Soulseek side),
// and the folders that empties. Best effort and idempotent - cleanup must never hide the error that led to it.
async function cleanUpSlskdDownload(file: SlskSearchResult, trace: DownloadTrace): Promise<void> {
    try {
        if (trace.transferId) await removeTransferRecord(file.user, trace.transferId);

        const { downloadsPath } = getConfig();
        if (!downloadsPath) return;
        const downloadsRoot = resolve(downloadsPath);

        let sourcePath = trace.sourcePath ?? null;
        if (!sourcePath) {
            // slskd keeps unfinished transfers in its own `incomplete` folder, so only a finished file (same
            // name and exact size) can be in the downloads tree - never match on the name alone
            const remoteBasename = file.file.replace(/\\/g, "/").split("/").pop() ?? file.file;
            const segments = await locateDownloadedFile(remoteBasename, file.size).catch(() => null);
            if (segments) sourcePath = resolveInsideDownloads(downloadsPath, segments);
        }

        if (sourcePath) {
            await rm(sourcePath, { force: true });
            await pruneEmptyDirs(dirname(sourcePath), downloadsRoot);
        }
    } catch (error) {
        console.error(`[soulseek] couldn't fully clean up the download from ${file.user}: ${error}`);
    }
}

// enqueues a download through slskd, polls until it finishes, then moves the finished file off the shared
// downloads mount into `destPath`; the peer-supplied filename is never trusted for anything beyond locating
// the file slskd itself already validated and saved. However it ends, nothing of it stays on the Soulseek side.
export async function downloadFromSoulseek(
    file: SlskSearchResult,
    destPath: string,
    onProgress?: (progress: DownloadProgress) => void,
    // the request was cancelled (utils/requestCancel.ts): the transfer is dropped within a second
    signal?: AbortSignal
): Promise<void> {
    const trace: DownloadTrace = {};
    try {
        await runDownload(file, destPath, onProgress, trace, signal);
    } catch (error) {
        await cleanUpSlskdDownload(file, trace);
        throw error;
    }
    // the copy landed: slskd's own downloads dir must end up empty again, so the source goes now
    await cleanUpSlskdDownload(file, trace);
    onProgress?.({ bytesDownloaded: file.size, totalBytes: file.size, speedBytesPerSec: 0, etaSeconds: 0 });
}

async function runDownload(
    file: SlskSearchResult,
    destPath: string,
    onProgress: ((progress: DownloadProgress) => void) | undefined,
    trace: DownloadTrace,
    signal?: AbortSignal
): Promise<void> {
    const { downloadsPath } = getConfig();
    if (!downloadsPath) {
        throw createError({ statusCode: 500, statusMessage: "SOULSEEK_DOWNLOADS_PATH is not configured" });
    }

    const remoteBasename = file.file.replace(/\\/g, "/").split("/").pop() ?? file.file;

    const enqueueRes = await slskdFetch(`/api/v0/transfers/downloads/${encodeURIComponent(file.user)}`, {
        method: "POST",
        body: JSON.stringify([{ filename: file.file, size: file.size }])
    });

    if (!enqueueRes.ok) {
        throw new Error(`Failed to enqueue Soulseek download (status ${enqueueRes.status})`);
    }

    const { enqueued, failed } = await enqueueRes.json() as SlskdEnqueueResponse;
    // slskd echoes the name back, but a normalization difference must not turn a queued download into "rejected":
    // one file was sent, so one queued transfer is that file
    const sameFile = (name: string) => name === file.file || comparableName(name) === comparableName(file.file);
    const transfer = enqueued.find((t) => sameFile(t.filename)) ?? (enqueued.length === 1 && failed.length === 0 ? enqueued[0] : undefined);

    if (!transfer) {
        const reason = failed.find((f) => sameFile(f.filename))?.message ?? "not enqueued";
        throw new Error(`Soulseek download rejected: ${reason}`);
    }

    trace.transferId = transfer.id;

    let lastBytes = 0;
    let lastTick = Date.now();
    let finalState = transfer.state;

    // a peer that never moves a queued transfer past 0 bytes is a dead end (they may be offline, out of slots
    // forever, or just never coming back) - track how long we've been stuck at 0 and give up on this specific
    // peer once it's been too long, so the caller can retry with a different seller of the same file
    let stalledSinceMs: number | null = Date.now();
    let lastProgressMs = Date.now();
    let progressBytes = 0;
    let pollFailures = 0;

    // poll until the transfer reaches a terminal (Completed-flagged) state
    for (;;) {
        await cancellableDelay(1000, signal);

        const pollRes = await slskdFetch(`/api/v0/transfers/downloads/${encodeURIComponent(file.user)}/${transfer.id}`).catch(() => null);
        if (!pollRes?.ok) {
            // a transfer slskd no longer knows about (404) or an slskd that's gone away must not keep this
            // loop - and the request waiting on it - alive forever
            if (++pollFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
                throw new Error(`Lost track of the Soulseek transfer from ${file.user} (slskd stopped answering)`);
            }
            continue;
        }
        pollFailures = 0;

        const current = await pollRes.json() as SlskdTransfer;
        finalState = current.state;

        if (current.bytesTransferred > 0) {
            stalledSinceMs = null;
        }

        const now = Date.now();
        if (current.bytesTransferred > progressBytes) {
            progressBytes = current.bytesTransferred;
            lastProgressMs = now;
        }
        const elapsed = (now - lastTick) / 1000;
        if (elapsed >= 1 && onProgress) {
            const speedBytesPerSec = (current.bytesTransferred - lastBytes) / elapsed;
            const remaining = current.size - current.bytesTransferred;
            onProgress({
                bytesDownloaded: current.bytesTransferred,
                totalBytes: current.size,
                speedBytesPerSec,
                etaSeconds: speedBytesPerSec > 0 ? Math.round(remaining / speedBytesPerSec) : null
            });
            lastTick = now;
            lastBytes = current.bytesTransferred;
        }

        if (current.state.includes("Completed")) break;

        if (stalledSinceMs !== null && now - stalledSinceMs >= STALL_TIMEOUT_MS) {
            await removeTransferRecord(file.user, transfer.id);
            throw new Error(`Soulseek transfer from ${file.user} stalled at 0 bytes for over ${STALL_TIMEOUT_MS / 1000}s`);
        }

        if (stalledSinceMs === null && now - lastProgressMs >= NO_PROGRESS_TIMEOUT_MS) {
            await removeTransferRecord(file.user, transfer.id);
            throw new Error(`Soulseek transfer from ${file.user} made no progress for over ${NO_PROGRESS_TIMEOUT_MS / 1000}s`);
        }
    }

    if (!finalState.includes("Succeeded")) {
        throw new Error(`Soulseek transfer ended in state: ${finalState}`);
    }

    // the transfer succeeded, but slskd only exposes the result on disk - find it on the shared mount and copy it in
    let relativeSegments: string[] | null = null;
    for (let attempt = 0; attempt < 5 && !relativeSegments; attempt++) {
        relativeSegments = await locateDownloadedFile(remoteBasename, file.size);
        if (!relativeSegments) await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    if (!relativeSegments) {
        throw new Error("Soulseek transfer succeeded but the file couldn't be located on the shared downloads mount");
    }

    const sourcePath = resolveInsideDownloads(downloadsPath, relativeSegments);
    trace.sourcePath = sourcePath;

    await ensureDir(dirname(destPath));
    // copy + unlink instead of rename: destPath and the slskd downloads mount may live on different
    // filesystems (e.g. a remote SMB/NFS share), where a plain rename would fail across devices. The unlink
    // happens in downloadFromSoulseek once this returns.
    await copyFile(sourcePath, destPath);
}
