// Limits on connections that Node and Nitro leave open-ended.
//
//  - An HTTP connection on which nothing moves for IDLE_TIMEOUT_MS is closed. Node's default is to wait forever, so a
//    response to a client that vanished or stopped reading stayed in memory, buffers and open file included. A player
//    paused for longer than that asks for the rest of the song with a Range request when it resumes. WebSockets are
//    not concerned (`ws` clears the timeout, utils/socketGuard.ts looks after them).
//  - A WebSocket message is capped: `ws` accepts 100 MB by default, before any login check has run.
import type { Socket } from "node:net";
import { MAX_SOCKET_MESSAGE_BYTES } from "../utils/socketGuard";

// longer than anything a handler does in silence (MusicBrainz being waited out, a Discogs collection being read)
const IDLE_TIMEOUT_MS = 5 * 60_000;

export default defineNitroPlugin((nitroApp) => {
    if (import.meta.prerender) return;

    // read by the WebSocket adapter when the server starts, right after the plugins have run
    const websocket = nitroApp.h3App.websocket as { serverOptions?: Record<string, unknown> };
    websocket.serverOptions = { ...websocket.serverOptions, maxPayload: MAX_SOCKET_MESSAGE_BYTES };

    nitroApp.hooks.hook("request", (event) => {
        // the server object is Nitro's own; a request is the first place it can be reached from
        const socket = event.node.req.socket as (Socket & { server?: { timeout?: number } }) | undefined;
        if (!socket?.server) return;
        if (!socket.server.timeout) socket.server.timeout = IDLE_TIMEOUT_MS;
        // connections opened before that was set
        if (!socket.timeout) socket.setTimeout(IDLE_TIMEOUT_MS);
    });
});
