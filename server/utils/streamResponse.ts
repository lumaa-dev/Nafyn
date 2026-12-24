// Sends a file (or any Node stream) as the response, and lets go of everything when the client goes away.
//
// Use this instead of h3's `sendStream`. That one pipes and then only waits for the source to *end*: a client that
// disconnects half way (a skipped song, a closed tab, a phone losing its network) never makes it end, so the open
// file, its buffers, the request, the response and the handler's promise all stayed in memory for as long as the
// process lived. Players abort requests all day long, so the server slowly filled up until it ran out of memory.
import type { H3Event } from "h3";
import type { Readable } from "node:stream";

/**
 * Resolves once the response is over, however it ends. Rejects only when the source fails before anything was
 * sent, so the caller's error can still become a proper error response.
 */
export function streamResponse(event: H3Event, stream: Readable): Promise<void> {
    const res = event.node.res;
    // tells h3 the response is taken care of, also when the client left before a single byte was sent
    event._handled = true;

    // already gone: "close" has fired and will not fire again
    if (res.destroyed || res.writableEnded || !res.socket) {
        stream.once("error", () => {});
        stream.destroy();
        return Promise.resolve();
    }

    if (event.method === "HEAD") {
        stream.once("error", () => {});
        stream.destroy();
        res.end();
        return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
        const onClose = () => {
            // a no-op after a complete response; closes the file after an aborted one
            stream.destroy();
            resolve();
        };
        res.once("close", onClose);
        stream.on("error", (error) => {
            stream.destroy();
            if (res.destroyed) return;
            if (!res.headersSent) {
                res.off("close", onClose);
                event._handled = false;
                // they described the file, not the error that is sent instead
                for (const name of ["Content-Length", "Content-Range", "Content-Type", "Cache-Control"]) res.removeHeader(name);
                reject(error);
                return;
            }
            // half a file was sent: cutting the connection is the only way left to say so
            res.destroy();
        });
        stream.pipe(res);
    });
}
