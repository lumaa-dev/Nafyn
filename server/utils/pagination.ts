import type { H3Event } from "h3";

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

export interface PaginationParams {
    page: number,
    limit: number,
    offset: number
}

export interface Paginated<T> {
    items: T[],
    page: number,
    limit: number,
    total: number,
    hasMore: boolean
}

// reads `?page=&limit=` off the query string, clamped to sane bounds (page >= 1, 1 <= limit <= MAX_PAGE_LIMIT).
// `?offset=` (rows to skip) is read too when there is no `page`: released clients send it.
// Route docs write these parameters and the response shape out in full: see tests/meta/routeDocs.test.ts.
export function parsePagination(event: H3Event, defaultLimit: number = DEFAULT_PAGE_LIMIT): PaginationParams {
    const query = getQuery(event);

    let page = Number(query.page);
    if (!Number.isFinite(page) || page < 1) page = 1;
    page = Math.floor(page);

    let limit = Number(query.limit);
    if (!Number.isFinite(limit) || limit < 1) limit = defaultLimit;
    limit = Math.min(Math.floor(limit), MAX_PAGE_LIMIT);

    const skip = Math.floor(Number(query.offset));
    if (query.page === undefined && Number.isFinite(skip) && skip > 0) {
        return { page: Math.floor(skip / limit) + 1, limit, offset: skip };
    }

    return { page, limit, offset: (page - 1) * limit };
}

export function paginated<T>(items: T[], total: number, { page, limit, offset }: PaginationParams): Paginated<T> {
    return { items, page, limit, total, hasMore: offset + limit < total };
}
