import type { CatalogPreview } from "~~/server/entity/media/CatalogPreview";
import { isTokenExpired, useAuthToken } from "~/composables/useAuthToken";
import { buildCatalogEmbed } from "~/utils/catalogEmbed";

/** An API date (a full one, padded) cut back to what MusicBrainz knows of it: "2010-11-02", "2010-11" or "2010". */
export function catalogPreviewDate(date: string | Date | null, precision: "day" | "month" | "year" | null = "day"): string | null {
    if (!date) return null;
    return new Date(date).toISOString().slice(0, precision === "year" ? 4 : precision === "month" ? 7 : 10);
}

/**
 * Link preview tags (Open Graph + Discord component embed) of a catalog page. `fromPage` is the preview made from what
 * the page loaded, null when it loaded nothing. Crawlers have no login and run no scripts: for them the server reads
 * the public metadata itself (server/middleware/link-preview.ts), so this must be awaited by the page's setup.
 */
export async function useCatalogPreview(fromPage: () => CatalogPreview | null): Promise<void> {
    const { t, locale } = useNuxtApp().$i18n;
    const origin = useRequestURL().origin;
    const { token } = useAuthToken();
    const event = useRequestEvent();
    const publicPreview = shallowRef<CatalogPreview | null>(null);

    function formatDate(date: string): string {
        const parts = date.split("-").length;
        return new Date(date).toLocaleDateString(locale.value, {
            year: "numeric",
            month: parts > 1 ? "long" : undefined,
            day: parts > 2 ? "numeric" : undefined,
            timeZone: "UTC"
        });
    }

    const embed = computed(() => {
        const preview = fromPage() ?? publicPreview.value;
        if (!preview) return null;

        const kind = preview.kind === "album" ? preview.type : preview.kind;
        return buildCatalogEmbed(preview, origin, {
            kind: kind ? t(`search.kind.${kind}`) : null,
            date: preview.releaseDate ? formatDate(preview.releaseDate) : null,
            trackCount: preview.kind === "album" && preview.itemTotal > 0 ? t("playlist.embed.trackCount", { count: preview.itemTotal }, preview.itemTotal) : null,
            listeners: preview.listeners ? t("artist.listeners", { count: preview.listeners.toLocaleString(locale.value) }) : null,
            more: (count: number) => t("playlist.embed.more", { count }, count),
            open: t("playlist.embed.open")
        });
    });

    useSeoMeta({
        title: () => embed.value ? `Nafyn - ${embed.value.title}` : "Nafyn",
        description: () => embed.value?.description,
        ogSiteName: () => embed.value ? "Nafyn" : undefined,
        ogTitle: () => embed.value?.title,
        ogDescription: () => embed.value?.description,
        ogUrl: () => embed.value?.url,
        ogImage: () => embed.value?.image ?? undefined,
        twitterCard: () => embed.value ? "summary" : undefined
    });

    useHead(() => ({
        meta: embed.value
            ? [
                { property: "og:type", content: embed.value.ogType },
                ...embed.value.music
            ]
            : [],
        // Discord reads the payload from the server-rendered <head>; the string is already escaped for a script element
        script: embed.value
            ? [{ id: "discord:component-embed", type: "application/json", innerHTML: embed.value.discordEmbed }]
            : []
    }));

    const loadLinkPreview = event?.context.loadLinkPreview as (() => Promise<CatalogPreview | null>) | undefined;
    if (import.meta.server && loadLinkPreview && (!token.value || isTokenExpired(token.value))) {
        publicPreview.value = await loadLinkPreview();
    }
}
