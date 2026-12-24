// Reading what another server answered, within bounds. Pure: no Nitro auto-imports.
//
// A response whose body is neither read nor cancelled keeps its connection and buffers until the garbage collector
// happens to find it, and `arrayBuffer()` holds whatever the other side decides to send - a `Content-Length` check
// says nothing about an answer that carries none.

/** Drops a response whose body is not needed. */
export function discardBody(response: Response | null | undefined): void {
    if (response?.body && !response.bodyUsed) response.body.cancel().catch(() => {});
}

/** The body, or null as soon as it turns out to be larger than `maxBytes`. Throws when the connection breaks. */
export async function readBodyUpTo(response: Response, maxBytes: number): Promise<Uint8Array | null> {
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
        discardBody(response);
        return null;
    }
    if (!response.body) return new Uint8Array(0);

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
        }
        chunks.push(value);
    }

    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
