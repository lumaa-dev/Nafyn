// `NafynUser`s stuff
import { randomUUID, UUID } from "node:crypto";
import { getUsersDb, sqlInt } from "./db";
import type { NafynUser } from "../entity/NafynUser";
import { Permission } from "../entity/Permission";

interface UserRow {
    id: string,
    username: string,
    passwordHash: string,
    displayName: string | null,
    avatar: string | null,
    permissions: number,
    listenBrainz: string | null,
    discogs: string | null
}

function rowToUser(row: UserRow): NafynUser {
    return {
        id: row.id,
        username: row.username,
        displayName: row.displayName,
        avatar: row.avatar,
        permissions: row.permissions as unknown as Permission[],
        listenBrainz: row.listenBrainz,
        discogs: row.discogs
    };
}

// creates a `NafynUser`, id is generated as a UUID if not given
export async function createUser(user: Omit<NafynUser, "id"> & { id?: UUID }, passwordHash: string): Promise<NafynUser> {
    const id = (user.id ?? randomUUID()) as string;

    let permcount = typeof user.permissions == "number" ? user.permissions : 0;
    if (Array.isArray(user.permissions) && user.permissions.length > 1 && !user.permissions.includes(Permission.NONE)) {
        user.permissions.forEach((p) => permcount += p);
    }

    user.permissions = permcount;

    await getUsersDb().prepare(`
        INSERT INTO users (id, username, passwordHash, displayName, avatar, permissions, listenBrainz, discogs, createdAt)
        VALUES (:id, :username, :passwordHash, :displayName, :avatar, :permissions, :listenBrainz, :discogs, :createdAt)
    `).run({
        createdAt: Date.now(),
        id,
        username: user.username,
        passwordHash,
        displayName: user.displayName ?? null,
        avatar: user.avatar ?? null,
        permissions: user.permissions,
        listenBrainz: user.listenBrainz ?? null,
        discogs: user.discogs ?? null
    });


    return { ...user, id } as NafynUser;
}

export async function getUserById(id: UUID | string, compact: boolean = false): Promise<NafynUser | null> {
    let v: string = compact ? `id, username, displayName, avatar` : `*`
    const row = await getUsersDb().prepare(`SELECT ${v} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
    return row ? rowToUser(row) : null;
}

export async function getUserByUsername(username: string): Promise<NafynUser | null> {
    const row = await getUsersDb().prepare(`SELECT * FROM users WHERE username = ?`).get(username) as UserRow | undefined;
    return row ? rowToUser(row) : null;
}

// gets stored password hash for a username, used by login to verify a password against it
export async function getPasswordHash(username: string): Promise<string | null> {
    const row = await getUsersDb().prepare(`SELECT passwordHash FROM users WHERE username = ?`).get(username) as { passwordHash: string } | undefined;
    return row?.passwordHash ?? null;
}

export async function getPasswordHashById(id: string): Promise<string | null> {
    const row = await getUsersDb().prepare(`SELECT passwordHash FROM users WHERE id = ?`).get(id) as { passwordHash: string } | undefined;
    return row?.passwordHash ?? null;
}

export async function setPasswordHash(id: string, passwordHash: string): Promise<void> {
    await getUsersDb().prepare(`UPDATE users SET passwordHash = ? WHERE id = ?`).run(passwordHash, id);
}

export async function getPermissionsById(id: UUID | string): Promise<number | null> {
    const row = await getUsersDb().prepare(`SELECT permissions FROM users WHERE id = ?`).get(id) as { permissions: number } | undefined;
    return row?.permissions ?? null;
}

export async function isUsernameTaken(username: string): Promise<boolean> {
    const row = await getUsersDb().prepare(`SELECT 1 FROM users WHERE username = ?`).get(username);
    return !!row;
}

// partially updates a user; only defined fields are changed
export async function updateUser(id: string, changes: Partial<Omit<NafynUser, "id">>): Promise<NafynUser | null> {
    const existing = await getUserById(id);
    if (!existing) return null;

    const merged = { ...existing, ...changes };
    await getUsersDb().prepare(`
        UPDATE users
        SET username = :username, displayName = :displayName, avatar = :avatar, permissions = :permissions, listenBrainz = :listenBrainz, discogs = :discogs
        WHERE id = :id
    `).run({
        id,
        username: merged.username,
        displayName: merged.displayName ?? null,
        avatar: merged.avatar ?? null,
        permissions: merged.permissions as unknown as number,
        listenBrainz: merged.listenBrainz ?? null,
        discogs: merged.discogs ?? null
    });

    return merged;
}

export async function deleteUser(id: string): Promise<boolean> {
    const result = await getUsersDb().prepare(`DELETE FROM users WHERE id = ?`).run(id);
    return result.changes > 0;
}

export async function listUsers(limit?: number, offset?: number): Promise<NafynUser[]> {
    let sql = `SELECT * FROM users ORDER BY username ASC`;
    if (limit !== undefined) {
        sql += ` LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset ?? 0)}`;
    }
    const rows = await getUsersDb().prepare(sql).all() as UserRow[];
    return rows.map(rowToUser);
}

export async function getUsersByIds(ids: readonly string[]): Promise<NafynUser[]> {
    if (ids.length === 0) return [];
    const rows = await getUsersDb().prepare(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`).all(...ids) as UserRow[];
    return rows.map(rowToUser);
}

export async function countUsers(): Promise<number> {
    const row = await getUsersDb().prepare(`SELECT COUNT(*) AS count FROM users`).get() as { count: number };
    return Number(row.count);
}

// how many accounts hold the ADMIN bit. Used by self-service account deletion (GDPR art. 17): the right to
// erasure is unconditional, but an instance left with no administrator can never be administered again, so
// the last admin is asked to hand ADMIN to somebody else first rather than being silently allowed to brick
// the install. Anyone who really is the only account can still delete it - see the route for that case.
export async function countAdmins(): Promise<number> {
    const row = await getUsersDb().prepare(
        `SELECT COUNT(*) AS count FROM users WHERE (permissions & ?) <> 0`
    ).get(Permission.ADMIN) as { count: number };
    return Number(row.count);
}

// ids of every account holding `permission` (ADMIN counts as holding all of them, same as hasPermission()).
// Used to fan request notifications out to the people who manage requests.
export async function listUserIdsWithPermission(permission: Permission): Promise<string[]> {
    const rows = await getUsersDb().prepare(
        `SELECT id FROM users WHERE (permissions & ?) <> 0 OR (permissions & ?) <> 0`
    ).all(permission, Permission.ADMIN) as { id: string }[];
    return rows.map((r) => r.id);
}

// The instance's Owner: the oldest account (createdAt, then id for the impossible tie). Internal only - never in an
// API response, never shown by a client: it is the one rank above ADMIN (canManageUser), it cannot be handed over
// and nobody can take it. When the Owner deletes their own account the next oldest becomes it, which this query
// gives for free (see ensureOwnerCanAdminister()).
export async function getOwnerId(): Promise<string | null> {
    const row = await getUsersDb().prepare(`SELECT id FROM users ORDER BY createdAt ASC, id ASC LIMIT 1`).get() as { id: string } | undefined;
    return row?.id ?? null;
}

// The Owner outranks every ADMIN, so an Owner without the ADMIN bit (the account that inherited the rank when
// the previous Owner deleted theirs) gets it: the one account nobody can edit must be able to run the instance.
export async function ensureOwnerCanAdminister(): Promise<string | null> {
    const ownerId = await getOwnerId();
    if (!ownerId) return null;
    await getUsersDb().prepare(`UPDATE users SET permissions = permissions | ? WHERE id = ? AND (permissions & ?) = 0`)
        .run(Permission.ADMIN, ownerId, Permission.ADMIN);
    return ownerId;
}

// display name for notifications - never the password hash or anything else on the row
export async function getUserDisplayName(id: string): Promise<string | null> {
    const row = await getUsersDb().prepare(`SELECT username, displayName FROM users WHERE id = ?`).get(id) as { username: string, displayName: string | null } | undefined;
    return row ? (row.displayName || row.username) : null;
}
