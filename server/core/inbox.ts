// The notifications inbox: every notification a person was sent, kept so the apps and the web can list them with
// a read/unread state (GET /api/v1/notifications). Pushes and the inbox are one thing seen twice: whatever the
// dispatcher (core/notifications.ts) pushes to someone is first written here, and the push carries that row's
// id and the person's unread count (the app icon badge).
//
// What is stored is the English text *and* the localization keys + arguments the APNs alert carries
// (`NAFYN_<EVENT>_TITLE` / `_BODY`), so every client shows a notification in its own language, the same way it
// shows the push. A hand-written notification (kind `custom`, CREATE_NOTIFICATIONS) has no keys: it is shown
// as written, and never links anywhere nor carries an image.
//
// No foreign key to `users` (Nafyn's convention): eraseAccount() deletes a person's inbox and forgets them as a
// sender. Rows older than INBOX_RETENTION_DAYS are swept by the retention tick.
import { randomUUID } from "node:crypto";
import { getConnection, getUsersDb, sqlInt } from "./db";
import { resolveTableOptions } from "./insightsSchema";
import type { NotificationEvent } from "../entity/Notification";

export const INBOX_RETENTION_DAYS = 180;

/** `featured`: someone featured a track on Discover (core/featured.ts). It has no `link` (an app released before
 * featured tracks decodes link types strictly): clients open Discover for that kind */
export type InboxKind = NotificationEvent | "custom" | "featured";
export const INBOX_LINK_TYPES = ["album", "track", "requests"] as const;
export type InboxLinkType = typeof INBOX_LINK_TYPES[number];

export interface InboxLink {
    type: InboxLinkType,
    /** the album's release-group / the track's recording MBID; absent for `requests` */
    id?: string
}

export interface InboxInput {
    kind: InboxKind,
    title: string,
    body: string,
    titleKey?: string | null,
    bodyKey?: string | null,
    args?: string[],
    imageUrl?: string | null,
    link?: InboxLink | null,
    senderId?: string | null
}

/** one notification as the API returns it */
export interface InboxNotification {
    id: string,
    kind: InboxKind,
    title: string,
    body: string,
    /** localization keys the apps already ship for push alerts; absent for hand-written notifications */
    titleKey: string | null,
    bodyKey: string | null,
    args: string[],
    /** a cover or an artist picture, secondary to the text */
    imageUrl: string | null,
    /** where opening it leads, when anywhere */
    link: InboxLink | null,
    /** who wrote a hand-written notification (null for Nafyn's own, or when that account is gone) */
    sender: { id: string, username: string, displayName: string | null } | null,
    createdAt: number,
    read: boolean,
    readAt: number | null
}

interface InboxRow {
    id: string,
    kind: string,
    title: string,
    body: string,
    titleKey: string | null,
    bodyKey: string | null,
    args: string | null,
    imageUrl: string | null,
    linkType: string | null,
    linkId: string | null,
    senderId: string | null,
    senderUsername: string | null,
    senderDisplayName: string | null,
    createdAt: number | string,
    readAt: number | string | null
}

export async function createInboxTables(): Promise<void> {
    const conn = await getConnection();
    try {
        const tableOptions = await resolveTableOptions(conn);
        await conn.query(`
            CREATE TABLE IF NOT EXISTS notifications (
                id VARCHAR(36) PRIMARY KEY,
                userId VARCHAR(36) NOT NULL,
                kind VARCHAR(32) NOT NULL,
                title VARCHAR(255) NOT NULL,
                body TEXT NOT NULL,
                titleKey VARCHAR(64) NULL,
                bodyKey VARCHAR(64) NULL,
                args TEXT NULL,
                imageUrl TEXT NULL,
                linkType VARCHAR(16) NULL,
                linkId VARCHAR(64) NULL,
                senderId VARCHAR(36) NULL,
                createdAt BIGINT NOT NULL,
                readAt BIGINT NULL,
                INDEX idx_notifications_user_created (userId, createdAt),
                INDEX idx_notifications_user_read (userId, readAt),
                INDEX idx_notifications_sender (senderId)
            ) ${tableOptions}
        `);
    } finally {
        conn.release();
    }
}

function parseArgs(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
        return [];
    }
}

function rowToNotification(row: InboxRow): InboxNotification {
    const linkType = (INBOX_LINK_TYPES as readonly string[]).includes(row.linkType ?? "") ? row.linkType as InboxLinkType : null;
    const readAt = row.readAt === null ? null : Number(row.readAt);
    return {
        id: row.id,
        kind: row.kind as InboxKind,
        title: row.title,
        body: row.body,
        titleKey: row.titleKey,
        bodyKey: row.bodyKey,
        args: parseArgs(row.args),
        imageUrl: row.imageUrl,
        link: linkType ? (row.linkId ? { type: linkType, id: row.linkId } : { type: linkType }) : null,
        sender: row.senderId && row.senderUsername
            ? { id: row.senderId, username: row.senderUsername, displayName: row.senderDisplayName }
            : null,
        createdAt: Number(row.createdAt),
        read: readAt !== null,
        readAt
    };
}

/** Writes one notification into each of these inboxes; returns each person's new row id. */
export async function addToInboxes(userIds: readonly string[], input: InboxInput): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    const recipients = [...new Set(userIds)];
    if (recipients.length === 0) return ids;

    const now = Date.now();
    const db = getUsersDb();
    const statement = db.prepare(`
        INSERT INTO notifications (id, userId, kind, title, body, titleKey, bodyKey, args, imageUrl, linkType, linkId, senderId, createdAt, readAt)
        VALUES (:id, :userId, :kind, :title, :body, :titleKey, :bodyKey, :args, :imageUrl, :linkType, :linkId, :senderId, :createdAt, NULL)
    `);
    for (const userId of recipients) {
        const id = randomUUID();
        await statement.run({
            id,
            userId,
            kind: input.kind,
            title: input.title.slice(0, 255),
            body: input.body,
            titleKey: input.titleKey ?? null,
            bodyKey: input.bodyKey ?? null,
            args: input.args && input.args.length > 0 ? JSON.stringify(input.args) : null,
            imageUrl: input.imageUrl ?? null,
            linkType: input.link?.type ?? null,
            linkId: input.link?.id ?? null,
            senderId: input.senderId ?? null,
            createdAt: now
        });
        ids.set(userId, id);
    }
    return ids;
}

const SELECT = `
    SELECT n.id, n.kind, n.title, n.body, n.titleKey, n.bodyKey, n.args, n.imageUrl, n.linkType, n.linkId, n.senderId,
           u.username AS senderUsername, u.displayName AS senderDisplayName, n.createdAt, n.readAt
    FROM notifications n
    LEFT JOIN users u ON u.id = n.senderId
`;

/** Newest first. */
export async function listInbox(userId: string, options: { unreadOnly: boolean, limit: number, offset: number }): Promise<InboxNotification[]> {
    const rows = await getUsersDb().prepare(`
        ${SELECT}
        WHERE n.userId = ? ${options.unreadOnly ? "AND n.readAt IS NULL" : ""}
        ORDER BY n.createdAt DESC, n.id DESC
        LIMIT ${sqlInt(options.limit)} OFFSET ${sqlInt(options.offset)}
    `).all(userId) as InboxRow[];
    return rows.map(rowToNotification);
}

export async function countInbox(userId: string, unreadOnly: boolean): Promise<number> {
    const row = await getUsersDb().prepare(
        `SELECT COUNT(*) AS count FROM notifications WHERE userId = ? ${unreadOnly ? "AND readAt IS NULL" : ""}`
    ).get(userId) as { count: number | string };
    return Number(row.count);
}

/** Unread count of each of these people (0 for anyone with nothing unread): the app icon badge. */
export async function unreadCounts(userIds: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>(userIds.map((id) => [id, 0]));
    if (userIds.length === 0) return counts;
    const placeholders = userIds.map(() => "?").join(", ");
    const rows = await getUsersDb().prepare(
        `SELECT userId, COUNT(*) AS count FROM notifications WHERE readAt IS NULL AND userId IN (${placeholders}) GROUP BY userId`
    ).all(...userIds) as { userId: string, count: number | string }[];
    for (const row of rows) counts.set(row.userId, Number(row.count));
    return counts;
}

export interface MarkInboxInput {
    /** these notifications only (the caller's own; anyone else's are ignored) */
    ids?: readonly string[],
    /** every notification of the caller, or - with `upTo` - every one created at or before it */
    all?: boolean,
    upTo?: number
}

/** Marks notifications read (`read`) or unread; returns how many changed. */
export async function markInbox(userId: string, input: MarkInboxInput, read: boolean): Promise<number> {
    const set = read ? `readAt = ?` : `readAt = NULL`;
    const params: unknown[] = read ? [Date.now(), userId] : [userId];
    let where = `userId = ? AND readAt IS ${read ? "NULL" : "NOT NULL"}`;

    if (input.all) {
        if (typeof input.upTo === "number" && Number.isFinite(input.upTo)) {
            where += ` AND createdAt <= ?`;
            params.push(Math.floor(input.upTo));
        }
    } else {
        const ids = [...new Set(input.ids ?? [])];
        if (ids.length === 0) return 0;
        where += ` AND id IN (${ids.map(() => "?").join(", ")})`;
        params.push(...ids);
    }

    const result = await getUsersDb().prepare(`UPDATE notifications SET ${set} WHERE ${where}`).run(...params);
    return result.changes;
}

/** Erasure: the person's own inbox. */
export async function deleteInboxForUser(userId: string): Promise<number> {
    const result = await getUsersDb().prepare(`DELETE FROM notifications WHERE userId = ?`).run(userId);
    return result.changes;
}

/** Erasure: what they wrote stays in other people's inboxes (it is theirs now), without saying who wrote it. */
export async function forgetInboxSender(userId: string): Promise<number> {
    const result = await getUsersDb().prepare(`UPDATE notifications SET senderId = NULL WHERE senderId = ?`).run(userId);
    return result.changes;
}

/** Export (GDPR art. 15): the person's inbox, oldest first. */
export async function listInboxForExport(userId: string): Promise<InboxNotification[]> {
    const rows = await getUsersDb().prepare(`${SELECT} WHERE n.userId = ? ORDER BY n.createdAt ASC`).all(userId) as InboxRow[];
    return rows.map(rowToNotification);
}

/** Retention: notifications older than `days`, read or not. */
export async function pruneInbox(days: number = INBOX_RETENTION_DAYS): Promise<number> {
    const result = await getUsersDb().prepare(`DELETE FROM notifications WHERE createdAt < ?`).run(Date.now() - days * 86_400_000);
    return result.changes;
}
