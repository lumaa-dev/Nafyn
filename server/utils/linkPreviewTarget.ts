// Which requests get the link preview of a catalog page without a login. Pure, so it runs under `bun test`.
import type { CatalogKind } from "../entity/media/CatalogPreview";
import { isUuid } from "./ids";

const KINDS: Record<string, CatalogKind> = { t: "track", a: "album", ar: "artist" };

export interface LinkPreviewTarget {
    kind: CatalogKind,
    id: string,
    releaseId: string | null
}

/** `/t/<mbid>`, `/a/<mbid>[?release=<mbid>]`, `/ar/<mbid>`; null for every other page. */
export function linkPreviewTarget(path: string): LinkPreviewTarget | null {
    const [pathname, query] = path.split("?", 2);
    const match = /^\/(t|a|ar)\/([^/]+)\/?$/.exec(pathname!);
    if (!match || !isUuid(match[2])) return null;
    const kind = KINDS[match[1]!]!;
    const release = kind === "album" ? new URLSearchParams(query).get("release") : null;
    return { kind, id: match[2].toLowerCase(), releaseId: isUuid(release) ? release.toLowerCase() : null };
}

/**
 * A person opening the page in a browser, who is sent to the login page at once. Browsers say so themselves
 * (`Sec-Fetch-Dest: document`, over https); a crawler built on a browser engine still names itself.
 */
export function isBrowserNavigation(secFetchDest: string | undefined, userAgent: string | undefined): boolean {
    return secFetchDest === "document" && !/bot\b|crawler|spider|externalhit|preview/i.test(userAgent ?? "");
}
