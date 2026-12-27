// What a route answers when MusicBrainz did not: 404 only when MusicBrainz itself says the ID is unknown. Busy,
// down or timed out is a 503 with a Retry-After - telling someone an album "does not exist" because MusicBrainz was
// busy for a moment is wrong, and clients treat a 404 as final.
import { createError, setResponseHeader, type H3Event } from "h3";
import { MusicBrainzError } from "./musicbrainzRepository";

const RETRY_AFTER_SECONDS = 5;

export function musicBrainzHttpError(event: H3Event, error: unknown, notFoundMessage: string) {
    if (error instanceof MusicBrainzError && (error.status === 404 || error.status === 400)) {
        return createError({ statusCode: 404, message: notFoundMessage });
    }
    if (error instanceof MusicBrainzError) {
        setResponseHeader(event, "Retry-After", RETRY_AFTER_SECONDS);
        return createError({ statusCode: 503, message: "MusicBrainz is busy, try again in a few seconds" });
    }
    return error as Error;
}
