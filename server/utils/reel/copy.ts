// the words of the highlight reel video, in English and French. The video is rendered on the server, where no
// browser i18n exists, so its few sentences live here. `*like this*` marks what is emphasised (drawn in italics);
// `{name}` is replaced by a value, after the markup was read, so a track called "*Wild*" cannot break the sentence.
import type { TextRun } from "../video";

export type ReelLocale = "en" | "fr";
export const REEL_LOCALES: ReelLocale[] = ["en", "fr"];

/** the reel's locale for an `Accept-Language` header or any language tag; English when it is neither */
export function pickReelLocale(value: string | null | undefined): ReelLocale {
    for (const part of (value ?? "").split(",")) {
        const tag = part.split(";")[0]!.trim().toLowerCase().slice(0, 2);
        if (tag === "fr") return "fr";
        if (tag === "en") return "en";
    }
    return "en";
}

interface Plural { one: string, other: string }

interface Copy {
    brand: string,
    /** the right-hand side of the header, `{yy}` = last two digits of the year */
    tag: string,
    year: { label: string, body: string, bodyStreak: string, bodyLight: string },
    artist: { label: string, body: string, bodyOne: string },
    album: { label: string, body: string, withTrack: string },
    track: { label: string, body: string },
    months: { label: string },
    summary: { artist: string, album: string, track: string },
    minutes: Plural,
    kicker: { top: string }
}

const COPY: Record<ReelLocale, Copy> = {
    en: {
        brand: "Nafyn",
        tag: "Music Year ’{yy}",
        year: {
            label: "Your {year}",
            body: "You listened for *{minutes}*. That is *{perDay} a day*, all year long. {artist} led the way.",
            bodyLight: "You listened for *{minutes}* this year. {artist} led the way.",
            bodyStreak: "You listened for *{minutes}*. That is *{perDay} a day*, all year long, with a streak of *{streak} days* in a row. {artist} led the way."
        },
        artist: {
            label: "Top artist",
            body: "*{artist}* took the top spot among {count} artists, with *{minutes}* of listening.",
            bodyOne: "*{artist}* was the one you kept coming back to, with *{minutes}* of listening."
        },
        album: {
            label: "Top album",
            body: "*{album}* by {artist} was your number one, with *{minutes}* of listening.",
            withTrack: "*{album}* by {artist} was your number one, with *{minutes}* of listening. You played “{track}” the most."
        },
        track: {
            label: "Top song",
            body: "*{track}* by {artist} was played *{plays}*, which makes it your most played song of {count}."
        },
        months: { label: "Top artist by month" },
        summary: { artist: "Top artist", album: "Top album", track: "Top song" },
        minutes: { one: "{n} minute", other: "{n} minutes" },
        kicker: { top: "Your top" }
    },
    fr: {
        brand: "Nafyn",
        tag: "Année musicale ’{yy}",
        year: {
            label: "Votre année {year}",
            body: "Vous avez écouté *{minutes}*. Soit *{perDay} par jour*, tout au long de l’année. {artist} a mené la danse.",
            bodyLight: "Vous avez écouté *{minutes}* cette année. {artist} a mené la danse.",
            bodyStreak: "Vous avez écouté *{minutes}*. Soit *{perDay} par jour*, tout au long de l’année, avec une série de *{streak} jours* d’affilée. {artist} a mené la danse."
        },
        artist: {
            label: "Artiste préféré",
            body: "*{artist}* a atteint la première place sur {count} artistes, avec *{minutes}* d’écoute.",
            bodyOne: "*{artist}* est celui vers qui vous êtes toujours revenu, avec *{minutes}* d’écoute."
        },
        album: {
            label: "Album préféré",
            body: "*{album}* de {artist} a décroché la première place, avec *{minutes}* d’écoute.",
            withTrack: "*{album}* de {artist} a décroché la première place, avec *{minutes}* d’écoute. Vous avez écouté « {track} » en boucle."
        },
        track: {
            label: "Morceau préféré",
            body: "*{track}* de {artist} a cumulé *{plays}*, ce qui en fait votre titre le plus écouté sur {count} morceaux."
        },
        months: { label: "Artiste préféré par mois" },
        summary: { artist: "Artiste préféré", album: "Album préféré", track: "Morceau préféré" },
        minutes: { one: "{n} minute", other: "{n} minutes" },
        kicker: { top: "Votre top" }
    }
};

export function copyFor(locale: ReelLocale): Copy {
    return COPY[locale];
}

export function formatNumber(value: number, locale: ReelLocale): string {
    return new Intl.NumberFormat(locale).format(Math.round(value));
}

export function formatMinutes(value: number, locale: ReelLocale): string {
    const rounded = Math.round(value);
    const forms = COPY[locale].minutes;
    const form = new Intl.PluralRules(locale).select(rounded) === "one" ? forms.one : forms.other;
    return form.replace("{n}", formatNumber(rounded, locale));
}

/** "N plays" / "N écoutes" */
export function formatPlays(value: number, locale: ReelLocale): string {
    const rounded = Math.round(value);
    const one = new Intl.PluralRules(locale).select(rounded) === "one";
    const word = locale === "fr" ? (one ? "écoute" : "écoutes") : (one ? "play" : "plays");
    return `${formatNumber(rounded, locale)} ${word}`;
}

export function monthName(month: number, locale: ReelLocale): string {
    return new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, month - 1, 1)));
}

export function monthShort(month: number, locale: ReelLocale): string {
    return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2000, month - 1, 1)));
}

/**
 * `template` with `*emphasis*` read first and `{name}` filled in after, as text runs. Emphasised runs are italic.
 * `values` are plain strings.
 */
export function richText(template: string, values: Record<string, string>): TextRun[] {
    const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
    return template
        .split("*")
        .map((segment, i) => ({ text: fill(segment), italic: i % 2 === 1 }))
        .filter((run) => run.text.length > 0);
}
