// The search store in MySQL: stored answers, and the MusicBrainz entities seen, with a FULLTEXT index over
// their tokens (see utils/search/store.ts). Public catalogue data only - no user id, and a stored answer is keyed
// on a hash of the query - so account erasure and export have nothing to do here.
import { getConnection, getLibrariesDb, sqlInt } from "./db";
import type { SearchDocument, SearchDocumentKind, SearchStore, StoredSearch } from "../utils/search/store";

const BATCH_SIZE = 50;
const SEARCH_RETENTION_MS = 30 * 24 * 60 * 60_000;
const DOCUMENT_RETENTION_MS = 90 * 24 * 60 * 60_000;

export async function createSearchTables(): Promise<void> {
    const conn = await getConnection();
    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS search_cache (
                cacheKey CHAR(64) PRIMARY KEY,
                payload MEDIUMTEXT NOT NULL,
                fetchedAt BIGINT NOT NULL,
                INDEX idx_search_cache_fetched (fetchedAt)
            ) DEFAULT CHARSET=utf8mb4
        `);
        await conn.query(`
            CREATE TABLE IF NOT EXISTS search_documents (
                kind VARCHAR(8) NOT NULL,
                mbid VARCHAR(36) NOT NULL,
                tokens TEXT NOT NULL,
                payload MEDIUMTEXT NOT NULL,
                updatedAt BIGINT NOT NULL,
                PRIMARY KEY (kind, mbid),
                INDEX idx_search_documents_updated (updatedAt),
                FULLTEXT KEY ft_search_documents_tokens (tokens)
            ) DEFAULT CHARSET=utf8mb4
        `);
    } finally {
        conn.release();
    }
}

export const mysqlSearchStore: SearchStore = {
    async read(key: string): Promise<StoredSearch | null> {
        const row = await getLibrariesDb().prepare(`SELECT payload, fetchedAt FROM search_cache WHERE cacheKey = ?`)
            .get<{ payload: string, fetchedAt: number }>(key);
        return row ? { payload: JSON.parse(row.payload), fetchedAt: Number(row.fetchedAt) } : null;
    },

    async write(key: string, payload: unknown, fetchedAt: number): Promise<void> {
        await getLibrariesDb().prepare(`
            INSERT INTO search_cache (cacheKey, payload, fetchedAt) VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE payload = VALUES(payload), fetchedAt = VALUES(fetchedAt)
        `).run(key, JSON.stringify(payload), fetchedAt);
    },

    async index(documents: SearchDocument[]): Promise<void> {
        const now = Date.now();
        // sorted, so two searches indexing the same entities at once lock the rows in one order (no deadlock)
        const usable = documents.filter((document) => document.tokens).sort((a, b) => a.id.localeCompare(b.id));
        for (let i = 0; i < usable.length; i += BATCH_SIZE) {
            const batch = usable.slice(i, i + BATCH_SIZE);
            await getLibrariesDb().prepare(`
                INSERT INTO search_documents (kind, mbid, tokens, payload, updatedAt) VALUES ${batch.map(() => "(?, ?, ?, ?, ?)").join(", ")}
                ON DUPLICATE KEY UPDATE tokens = VALUES(tokens), payload = VALUES(payload), updatedAt = VALUES(updatedAt)
            `).run(...batch.flatMap((document) => [document.kind, document.id, document.tokens, JSON.stringify(document.payload), now]));
        }
    },

    async find(kind: SearchDocumentKind, tokens: string[], limit: number): Promise<SearchDocument["payload"][]> {
        if (tokens.length === 0) return [];
        // no operators: in boolean mode bare words are optional, and the score counts how many match
        const against = tokens.join(" ");
        const rows = await getLibrariesDb().prepare(`
            SELECT payload FROM search_documents
            WHERE kind = ? AND MATCH(tokens) AGAINST (? IN BOOLEAN MODE)
            ORDER BY MATCH(tokens) AGAINST (? IN BOOLEAN MODE) DESC
            LIMIT ${sqlInt(limit)}
        `).all<{ payload: string }>(kind, against, against);
        return rows.map((row) => JSON.parse(row.payload) as SearchDocument["payload"]);
    }
};

export async function pruneSearchStore(): Promise<number> {
    const db = getLibrariesDb();
    const searches = await db.prepare(`DELETE FROM search_cache WHERE fetchedAt < ?`).run(Date.now() - SEARCH_RETENTION_MS);
    const documents = await db.prepare(`DELETE FROM search_documents WHERE updatedAt < ?`).run(Date.now() - DOCUMENT_RETENTION_MS);
    return searches.changes + documents.changes;
}
