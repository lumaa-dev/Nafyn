// ordered, idempotent schema migrations.
//
// Nafyn's schema setup is `initDatabases()` in db.ts: one big pile of CREATE TABLE IF NOT EXISTS, which holds
// the complete 1.0.0 schema. That works exactly once per table and then stops - IF NOT EXISTS skips the *whole*
// statement, so adding a column to an existing install is a no-op that fails silently on every machine except
// a fresh one. From 1.0.0 on, this runner is the escape hatch: an append-only list of small, individually
// idempotent steps, each recorded in `schema_migrations` once applied.
//
// Rules for anything added to MIGRATIONS below:
//   1. Never edit or reorder a migration that has shipped. Append a new one instead.
//   2. Every migration must be safe to run twice (guard with the *Exists helpers or IF NOT EXISTS). MySQL
//      does not roll DDL back, so a migration that dies halfway must be re-runnable from where it stopped -
//      the `schema_migrations` row is a fast-path skip, not the safety mechanism.
//   3. One statement per `conn.query()`. Never route DDL through `Db.exec()`, which splits on ";" and would
//      cut a statement in half at the first semicolon inside a string literal or comment.
import type { PoolConnection } from "mysql2/promise";
import { getConnection } from "./db";

export interface Migration {
    id: string,
    up: (conn: PoolConnection) => Promise<void>
}

// MySQL advisory lock name. Connection-scoped, which is why the runner holds one dedicated connection for
// its whole life instead of going through the pool statement by statement.
const LOCK_NAME = "nafyn_migrations";
const LOCK_TIMEOUT_SECONDS = 30;

// SECURITY: table/column/index names are compared as *values* against information_schema rather than being
// concatenated into SQL. Every one of these helpers is called with hard-coded literals today, but building
// identifiers by string concatenation is exactly how a future caller with a dynamic name introduces DDL
// injection - so the parameterized shape is the one that gets to exist.
export async function tableExists(conn: PoolConnection, table: string): Promise<boolean> {
    const [rows] = await conn.execute(
        `SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
        [table]
    );
    return (rows as unknown[]).length > 0;
}

export async function columnExists(conn: PoolConnection, table: string, column: string): Promise<boolean> {
    const [rows] = await conn.execute(
        `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
        [table, column]
    );
    return (rows as unknown[]).length > 0;
}

export async function indexExists(conn: PoolConnection, table: string, index: string): Promise<boolean> {
    const [rows] = await conn.execute(
        `SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
        [table, index]
    );
    return (rows as unknown[]).length > 0;
}

// append-only; see the rules at the top of this file. Every change listed here is also in the CREATE TABLE
// statements of db.ts / insightsSchema.ts, so a fresh install gets the final shape directly and each entry
// finds its work already done.
const MIGRATIONS: Migration[] = [
    {
        // the highlight reel video is rendered later, on the scheduler, in the language it was asked for in
        id: "2026-12-reel-locale",
        up: async (conn) => {
            if (!await tableExists(conn, "user_year_snapshots")) return;
            if (await columnExists(conn, "user_year_snapshots", "reel_locale")) return;
            await conn.query(`ALTER TABLE user_year_snapshots ADD COLUMN reel_locale VARCHAR(5) NOT NULL DEFAULT 'en'`);
        }
    },
    {
        // lets the stale sweep tell when a request Live Activity was last pushed to
        id: "2026-11-apn-activity-updated-at",
        up: async (conn) => {
            if (await columnExists(conn, "apn_activity_tokens", "updatedAt")) return;
            await conn.query(`ALTER TABLE apn_activity_tokens ADD COLUMN updatedAt BIGINT NULL`);
        }
    },
    {
        // requests can be cancelled ("cancelled", POST /api/v1/request/{id}/cancel): the status column's CHECK
        // listed every status but that one. Its name is whatever the server generated (MySQL: requests_chk_N,
        // MariaDB: the column name), so it is looked up, dropped and re-added under a known name.
        id: "2026-11-request-status-cancelled",
        up: async (conn) => {
            const [rows] = await conn.execute(
                `SELECT cc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause
                 FROM information_schema.CHECK_CONSTRAINTS cc
                 JOIN information_schema.TABLE_CONSTRAINTS tc
                   ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
                 WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'requests' AND tc.CONSTRAINT_TYPE = 'CHECK'`
            );
            const checks = rows as { name: string, clause: string }[];
            const statusChecks = checks.filter((c) => /status/i.test(c.clause) && /denied/i.test(c.clause));
            if (statusChecks.length > 0 && statusChecks.every((c) => /cancelled/i.test(c.clause))) return;
            for (const check of statusChecks) {
                if (/cancelled/i.test(check.clause)) continue;
                // the name comes from information_schema, not from input; backticks are escaped all the same
                await conn.query(`ALTER TABLE requests DROP CONSTRAINT \`${check.name.replace(/`/g, "``")}\``);
            }
            if (!checks.some((c) => c.name === "requests_status_chk")) {
                await conn.query(`ALTER TABLE requests ADD CONSTRAINT requests_status_chk CHECK (status IN ('waiting', 'searching', 'downloading', 'processing', 'completed', 'failed', 'denied', 'cancelled'))`);
            }
        }
    },
    {
        // imports can hold albums (a Discogs collection), not only tracks: what an item is, and its barcode
        id: "2026-11-import-items-albums",
        up: async (conn) => {
            if (!await columnExists(conn, "import_items", "kind")) {
                await conn.query(`ALTER TABLE import_items ADD COLUMN kind VARCHAR(8) NOT NULL DEFAULT 'track'`);
            }
            if (!await columnExists(conn, "import_items", "barcode")) {
                await conn.query(`ALTER TABLE import_items ADD COLUMN barcode VARCHAR(20) NULL`);
            }
        }
    },
    {
        // the hot paths had no index to use: `requests` had none at all (every "one live request per user"
        // check, the requests page and the pipeline's status scans read the whole table), the library album
        // pages filter `media` by albumId, and a playlist is read in position order
        id: "2026-11-hot-path-indexes",
        up: async (conn) => {
            const indexes: [table: string, name: string, ddl: string][] = [
                ["requests", "idx_requests_requestedBy_status", `ALTER TABLE requests ADD INDEX idx_requests_requestedBy_status (requestedBy, status)`],
                ["requests", "idx_requests_status_createdAt", `ALTER TABLE requests ADD INDEX idx_requests_status_createdAt (status, createdAt)`],
                ["requests", "idx_requests_createdAt", `ALTER TABLE requests ADD INDEX idx_requests_createdAt (createdAt)`],
                ["media", "idx_media_albumId", `ALTER TABLE media ADD INDEX idx_media_albumId (albumId)`],
                ["playlist_entries", "idx_playlist_entries_playlist_position", `ALTER TABLE playlist_entries ADD INDEX idx_playlist_entries_playlist_position (playlistId, position)`]
            ];
            for (const [table, name, ddl] of indexes) {
                if (!await indexExists(conn, table, name)) await conn.query(ddl);
            }
        }
    },
    {
        // scrobbling and the profile link moved to ListenBrainz: the old service's handle column and its table of
        // session keys (credentials nothing reads any more) go. A handle there is not one on ListenBrainz, so
        // nothing is carried over: users link their ListenBrainz account again.
        id: "2026-11-listenbrainz",
        up: async (conn) => {
            if (!await columnExists(conn, "users", "listenBrainz")) {
                await conn.query(`ALTER TABLE users ADD COLUMN listenBrainz TEXT NULL`);
            }
            if (await columnExists(conn, "users", "lastFm")) {
                await conn.query(`ALTER TABLE users DROP COLUMN lastFm`);
            }
            if (await tableExists(conn, "user_lastfm")) {
                await conn.query(`DROP TABLE user_lastfm`);
            }
        }
    },
    {
        // Android push (FCM): rows say which push service their token belongs to, and FCM registration tokens
        // are longer than APNs' hex tokens (~160 characters today, no documented maximum)
        id: "2026-11-push-platform",
        up: async (conn) => {
            for (const table of ["apn_devices", "apn_activity_tokens"] as const) {
                if (!await columnExists(conn, table, "platform")) {
                    await conn.query(`ALTER TABLE ${table} ADD COLUMN platform VARCHAR(16) NOT NULL DEFAULT 'ios' AFTER sessionId`);
                }
                if (await columnLength(conn, table, "token") < 512) {
                    await conn.query(`ALTER TABLE ${table} MODIFY COLUMN token VARCHAR(512) NOT NULL`);
                }
            }
        }
    },
    {
        // when each account was created, which decides the instance's Owner (the oldest account, getOwnerId()).
        // Existing rows never recorded it, so the column is backfilled from the oldest trace each account left
        // (sessions, requests, library, playlists, recently played), and the account the first registration made
        // ADMIN - the bootstrap admin, the real first account - is put first. Without any trace: now.
        id: "2026-12-users-created-at",
        up: async (conn) => {
            if (!await columnExists(conn, "users", "createdAt")) {
                await conn.query(`ALTER TABLE users ADD COLUMN createdAt BIGINT NOT NULL DEFAULT 0`);
            }
            if (!await indexExists(conn, "users", "idx_users_createdAt")) {
                await conn.query(`ALTER TABLE users ADD INDEX idx_users_createdAt (createdAt)`);
            }

            const [userRows] = await conn.query(`SELECT id, permissions FROM users WHERE createdAt = 0`);
            const users = userRows as { id: string, permissions: number }[];
            if (users.length === 0) return;

            const traces: [table: string, userColumn: string, timeColumn: string][] = [
                ["sessions", "userId", "createdAt"],
                ["requests", "requestedBy", "createdAt"],
                ["library_entries", "userId", "addedAt"],
                ["playlists", "ownerId", "createdAt"],
                ["recently_played", "userId", "playedAt"]
            ];
            const oldest = new Map<string, number>();
            for (const [table, userColumn, timeColumn] of traces) {
                if (!await tableExists(conn, table)) continue;
                // hard-coded identifiers from the list above, never input
                const [rows] = await conn.query(`SELECT ${userColumn} AS userId, MIN(${timeColumn}) AS at FROM ${table} WHERE ${userColumn} IS NOT NULL GROUP BY ${userColumn}`);
                for (const row of rows as { userId: string, at: number | string | null }[]) {
                    const at = Number(row.at);
                    if (!Number.isFinite(at) || at <= 0) continue;
                    oldest.set(row.userId, Math.min(oldest.get(row.userId) ?? Infinity, at));
                }
            }

            const now = Date.now();
            const createdAt = new Map(users.map((u) => [u.id, oldest.get(u.id) ?? now]));

            // ADMIN was bit 512 until 2026-12-permission-create-notifications (the next migration) moved it
            const [remapped] = await conn.execute(`SELECT 1 FROM schema_migrations WHERE id = ? LIMIT 1`, ["2026-12-permission-create-notifications"]);
            const adminBit = (remapped as unknown[]).length > 0 ? 1024 : 512;
            const bootstrap = users
                .filter((u) => (Number(u.permissions) & adminBit) !== 0)
                .sort((a, b) => createdAt.get(a.id)! - createdAt.get(b.id)! || a.id.localeCompare(b.id))[0];
            if (bootstrap) {
                const first = Math.min(...createdAt.values());
                if (createdAt.get(bootstrap.id)! > first || [...createdAt.entries()].some(([id, at]) => at === first && id !== bootstrap.id)) {
                    createdAt.set(bootstrap.id, first - 1);
                }
            }

            for (const [id, at] of createdAt) {
                await conn.execute(`UPDATE users SET createdAt = ? WHERE id = ? AND createdAt = 0`, [at, id]);
            }
        }
    },
    {
        // CREATE_NOTIFICATIONS takes bit 512 and ADMIN, which must stay the highest bit, moves to 1024. Not a
        // swap (1024 was free), but running it twice would turn every CREATE_NOTIFICATIONS holder into an ADMIN,
        // so the schema_migrations row is written in the same transaction as the UPDATE and checked inside it.
        id: "2026-12-permission-create-notifications",
        up: async (conn) => {
            const id = "2026-12-permission-create-notifications";
            await conn.beginTransaction();
            try {
                const [done] = await conn.execute(`SELECT id FROM schema_migrations WHERE id = ? FOR UPDATE`, [id]);
                if ((done as unknown[]).length === 0) {
                    await conn.query(`UPDATE users SET permissions = (permissions & ~512) | 1024 WHERE (permissions & 512) <> 0`);
                    await conn.execute(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)`, [id, Date.now()]);
                }
                await conn.commit();
            } catch (error) {
                await conn.rollback().catch(() => {});
                throw error;
            }
        }
    },
    {
        // the search page asks MusicBrainz directly now; both tables only ever held copies of its answers
        id: "2026-12-drop-search-store",
        up: async (conn) => {
            await conn.query(`DROP TABLE IF EXISTS search_cache`);
            await conn.query(`DROP TABLE IF EXISTS search_documents`);
        }
    }
];

async function columnLength(conn: PoolConnection, table: string, column: string): Promise<number> {
    const [rows] = await conn.execute(
        `SELECT CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
        [table, column]
    );
    return Number((rows as { length: number | null }[])[0]?.length ?? 0);
}

async function appliedIds(conn: PoolConnection): Promise<Set<string>> {
    const [rows] = await conn.query(`SELECT id FROM schema_migrations`);
    return new Set((rows as { id: string }[]).map((r) => r.id));
}

export async function runMigrations(): Promise<void> {
    const conn = await getConnection();

    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                id VARCHAR(191) PRIMARY KEY,
                applied_at BIGINT NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
        `);

        // Two Nafyn processes booting at once (a restart overlapping the old process, or a second replica)
        // would otherwise race on the same ALTER. GET_LOCK returns 1 on acquire, 0 on timeout, NULL on error.
        const [lockRows] = await conn.execute(`SELECT GET_LOCK(?, ?) AS acquired`, [LOCK_NAME, LOCK_TIMEOUT_SECONDS]);
        const acquired = (lockRows as { acquired: number | null }[])[0]?.acquired;
        if (acquired !== 1) {
            // Another process is mid-migration. It will finish the work; carrying on without the lock is the
            // one thing that must not happen, so bail loudly rather than run DDL concurrently.
            throw new Error(`Could not acquire the '${LOCK_NAME}' lock within ${LOCK_TIMEOUT_SECONDS}s - another instance is migrating`);
        }

        try {
            const done = await appliedIds(conn);

            for (const migration of MIGRATIONS) {
                if (done.has(migration.id)) continue;

                await migration.up(conn);
                await conn.execute(
                    `INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE applied_at = applied_at`,
                    [migration.id, Date.now()]
                );
            }
        } finally {
            await conn.execute(`SELECT RELEASE_LOCK(?)`, [LOCK_NAME]).catch(() => {});
        }
    } finally {
        conn.release();
    }
}
