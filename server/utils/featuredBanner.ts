// featured track banner storage: validates + crops an upload to a fixed 1800x600 webp under
// .data/featured/<featuredId>.webp (the Discover banner is about 3:1 on every client)
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { rm, writeFile } from "node:fs/promises";
import { imageSize } from "image-size";
import { assertUuid } from "./ids";
import { assertSafeImageDimensions, cropImage } from "./imageUpload";
import { ensureDir } from "./ensureDir";

const BANNER_DIR = join(process.cwd(), ".data", "featured");
const TMP_DIR = join(process.cwd(), ".data", "tmp");
export const BANNER_WIDTH = 1800;
export const BANNER_HEIGHT = 600;
/** the smallest upload accepted: below that a banner is visibly blurry on a wide screen */
const MIN_WIDTH = 900;
const MIN_HEIGHT = 300;
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["png", "jpg", "jpeg", "webp"]);

// SECURITY: the id comes from a route param; requiring the UUID shape stops `../` traversal reads
export function featuredBannerFilePath(featuredId: string): string {
    assertUuid(featuredId, "featured track ID");
    const path = resolve(BANNER_DIR, `${featuredId}.webp`);
    if (!path.startsWith(resolve(BANNER_DIR) + sep)) {
        throw createError({ statusCode: 400, statusMessage: "Invalid featured track ID" });
    }
    return path;
}

/** Checks an upload before anything is stored, so a bad image refuses the whole feature (nothing half-made). */
export function validateFeaturedBanner(buffer: Buffer): string {
    if (buffer.length > MAX_UPLOAD_BYTES) {
        throw createError({ statusCode: 413, statusMessage: "Banner image is too large (max 16 MB)" });
    }
    let dimensions;
    try {
        dimensions = imageSize(buffer);
    } catch {
        throw createError({ statusCode: 400, statusMessage: "Unrecognized image format" });
    }
    if (!dimensions.type || !ALLOWED_TYPES.has(dimensions.type)) {
        throw createError({ statusCode: 400, statusMessage: "Banner image must be a PNG, JPEG or WebP image" });
    }
    assertSafeImageDimensions(dimensions.width, dimensions.height);
    if (dimensions.width < MIN_WIDTH || dimensions.height < MIN_HEIGHT) {
        throw createError({ statusCode: 400, statusMessage: `Banner image must be at least ${MIN_WIDTH}x${MIN_HEIGHT}px` });
    }
    return dimensions.type;
}

export async function saveFeaturedBanner(featuredId: string, buffer: Buffer, type: string): Promise<void> {
    await ensureDir(TMP_DIR);
    await ensureDir(BANNER_DIR);
    const tempPath = join(TMP_DIR, `${randomUUID()}.${type}`);
    await writeFile(tempPath, buffer);
    try {
        await cropImage(tempPath, featuredBannerFilePath(featuredId), BANNER_WIDTH, BANNER_HEIGHT, type);
    } finally {
        await rm(tempPath, { force: true });
    }
}
