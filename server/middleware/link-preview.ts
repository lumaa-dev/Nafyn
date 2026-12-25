// Gives the catalog pages (/t, /a, /ar) a way to read their link preview while they render for a crawler, which has no
// login (see utils/linkPreview.ts). On the event rather than behind an API route: only the page needs it, and nothing
// is looked up unless the page asks. A person's browser gets none, and is redirected to the login page as before.
import { getClientIP } from "../utils/clientIp";
import { loadLinkPreview } from "../utils/linkPreview";
import { isBrowserNavigation, linkPreviewTarget } from "../utils/linkPreviewTarget";

export default defineEventHandler((event) => {
    const target = linkPreviewTarget(event.path ?? "");
    if (!target || isBrowserNavigation(getHeader(event, "sec-fetch-dest"), getHeader(event, "user-agent"))) return;
    event.context.loadLinkPreview = () => loadLinkPreview(target.kind, target.id, target.releaseId, getClientIP(event));
});
