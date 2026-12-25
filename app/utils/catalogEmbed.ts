// Link previews of the catalog pages (/t, /a, /ar): the Open Graph tags crawlers read, with the music:* properties
// (https://ogp.me/#type_music), and the Discord component embed
// (https://docs.discord.com/developers/link-previews/component-embeds) that replaces Discord's own card. Same shape and
// same rules as playlistEmbed.ts, which it borrows its escaping and size handling from.
//
// Pure (no Nuxt auto-imports), so it runs under `bun test`.
import type { CatalogPreview, CatalogPreviewItem } from "../../server/entity/media/CatalogPreview";
import { coverArchiveUrl, parseCoverArtUrl } from "../../server/utils/coverUrl";
import { DISCORD_EMBED_MAX_BYTES, embedByteLength, embedClip, escapeDiscordMarkdown, embedScriptSafeJson } from "./playlistEmbed";

const MAX_LISTED_ITEMS = 5;
const MAX_DESCRIPTION = 300;

export interface CatalogEmbedLabels {
    /** "Track", "Album", "EP", "Artist"; null when MusicBrainz doesn't say */
    kind: string | null,
    /** the release date, written for the reader */
    date: string | null,
    /** "12 tracks" */
    trackCount: string | null,
    /** "1,204 listeners on ListenBrainz" */
    listeners: string | null,
    /** "and 7 more", given how many were left out of the list */
    more: (count: number) => string,
    /** the link button's text */
    open: string
}

export interface CatalogEmbed {
    url: string,
    title: string,
    description: string,
    /** absolute, reachable without a login; null when there is no picture to show */
    image: string | null,
    ogType: "music.song" | "music.album" | "profile",
    /** the `music:*` properties, each at most once: Nuxt's head manager keeps only the last of a repeated one, so an
     * album's songs (`music:song`) are left out */
    music: { property: string, content: string }[],
    /** the JSON for `<script id="discord:component-embed">`, already safe to put inside a script element */
    discordEmbed: string
}

function formatLength(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

// Nafyn's own cover endpoint needs a login, which a crawler does not have: the archive's address stands in
function publicImage(image: string | null): string | null {
    if (!image) return null;
    const cover = parseCoverArtUrl(image);
    if (cover) return coverArchiveUrl(cover.kind, cover.id, 500);
    return image.startsWith("https://") ? image : null;
}

function facts(preview: CatalogPreview, labels: CatalogEmbedLabels): string[] {
    return [
        labels.kind,
        preview.duration > 0 ? formatLength(preview.duration) : null,
        labels.date,
        labels.trackCount,
        labels.listeners,
        preview.label
    ].filter((fact): fact is string => !!fact);
}

function musicTags(preview: CatalogPreview, origin: string): CatalogEmbed["music"] {
    if (preview.kind === "artist") return [];
    const tags: CatalogEmbed["music"] = [];
    const add = (property: string, content: string | number | null | undefined) => {
        if (content) tags.push({ property, content: String(content) });
    };

    if (preview.kind === "track") {
        add("music:duration", preview.duration);
        if (preview.album?.id) add("music:album", `${origin}/a/${preview.album.id}`);
    }
    if (preview.artist?.id) add("music:musician", `${origin}/ar/${preview.artist.id}`);
    add("music:release_date", preview.releaseDate);
    return tags;
}

function listLine(item: CatalogPreviewItem, index: number, kind: CatalogPreview["kind"]): string {
    const title = `**${escapeDiscordMarkdown(embedClip(item.title, 60))}**`;
    const note = kind === "album" ? (item.duration > 0 ? formatLength(item.duration) : null) : item.releaseDate?.slice(0, 4);
    // an album's tracks are numbered; an artist's releases are not a ranking
    return `${kind === "album" ? `${index + 1}.` : "-"} ${title}${note ? ` - ${note}` : ""}`;
}

function buildDiscordPayload(preview: CatalogPreview, labels: CatalogEmbedLabels, url: string, image: string | null, listed: number, textMax: number): string {
    const text = textMax > 0 ? preview.text?.replace(/\s+/g, " ").trim() : null;
    const by = [preview.artist?.name, preview.album?.title]
        .filter((part): part is string => !!part)
        .map((part) => escapeDiscordMarkdown(embedClip(part, 100)))
        .join(" · ");
    const small = facts(preview, labels).map((fact) => escapeDiscordMarkdown(embedClip(fact, 80))).join(" · ");

    const heading = [
        `## ${escapeDiscordMarkdown(embedClip(preview.title, 100))}`,
        by || null,
        text ? escapeDiscordMarkdown(embedClip(text, textMax)) : null,
        small ? `-# ${small}` : null
    ].filter(Boolean).join("\n");

    const components: unknown[] = [
        image
            ? { type: 9, components: [{ type: 10, content: heading }], accessory: { type: 11, media: { url: image } } }
            : { type: 10, content: heading }
    ];

    if (listed > 0) {
        const lines = preview.items.slice(0, listed).map((item, i) => listLine(item, i, preview.kind));
        const left = preview.itemTotal - lines.length;
        if (left > 0) lines.push(`-# ${escapeDiscordMarkdown(labels.more(left))}`);

        components.push({ type: 14, divider: true, spacing: 1 }, { type: 10, content: lines.join("\n") });
    }

    components.push({
        type: 1,
        components: [{ type: 2, style: 5, label: embedClip(labels.open, 80), url }]
    });

    return embedScriptSafeJson({ type: 17, components });
}

export function buildCatalogEmbed(preview: CatalogPreview, origin: string, labels: CatalogEmbedLabels): CatalogEmbed {
    const prefix = { track: "t", album: "a", artist: "ar" }[preview.kind];
    const url = `${origin}/${prefix}/${encodeURIComponent(preview.id)}${preview.releaseId ? `?release=${encodeURIComponent(preview.releaseId)}` : ""}`;
    const image = publicImage(preview.image);

    // shrink until it fits: fewer listed items first, then a shorter text, then none
    const attempts: [number, number][] = [];
    for (let listed = Math.min(MAX_LISTED_ITEMS, preview.items.length); listed >= 0; listed--) attempts.push([listed, MAX_DESCRIPTION]);
    attempts.push([0, 120], [0, 0]);

    let discordEmbed = "";
    for (const [listed, textMax] of attempts) {
        discordEmbed = buildDiscordPayload(preview, labels, url, image, listed, textMax);
        if (embedByteLength(discordEmbed) <= DISCORD_EMBED_MAX_BYTES) break;
    }

    // a biography describes an artist by itself; a song or an album is first of all somebody's
    const bio = preview.kind === "artist" ? preview.text?.replace(/\s+/g, " ").trim() : null;
    const description = bio || [preview.artist?.name, preview.album?.title, ...facts(preview, labels)].filter(Boolean).join(" · ");

    return {
        url,
        title: preview.title,
        description: embedClip(description, MAX_DESCRIPTION),
        image,
        ogType: preview.kind === "track" ? "music.song" : preview.kind === "album" ? "music.album" : "profile",
        music: musicTags(preview, origin),
        discordEmbed
    };
}
