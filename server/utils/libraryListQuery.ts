import type { H3Event } from "h3";
import { isLibrarySort, LIBRARY_SORTS, type LibraryListOptions } from "./libraryList";

// reads `?q=` and `?sort=` off the query string of a library list (tracks, albums)
export function parseLibraryListQuery(event: H3Event): LibraryListOptions {
    const query = getQuery(event);

    const sort = query.sort;
    if (sort !== undefined && sort !== "" && !isLibrarySort(sort)) {
        throw createError({ statusCode: 400, statusMessage: `\`sort\` must be one of: ${LIBRARY_SORTS.join(", ")}` });
    }

    const text = typeof query.q === "string" ? query.q.trim() : "";
    return { query: text || undefined, sort: isLibrarySort(sort) ? sort : undefined };
}
