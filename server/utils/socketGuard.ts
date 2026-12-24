// Closes WebSockets whose other end is gone or not reading.
//
// A phone that loses its network never says goodbye: without a check its socket, its listeners and everything
// queued for it stay in memory, and it keeps counting against the account's socket limit. So every socket is pinged
// (browsers and the apps answer on their own, below any code of ours), and one that did not answer, or that has too
// much waiting to be sent, is cut.
import type { Peer } from "crossws";

const PING_INTERVAL_MS = 30_000;
/** What may wait for one client. A Unity state (the largest message) is a few hundred KB at most in practice. */
const MAX_PENDING_BYTES = 16 * 1024 * 1024;
/** Above this, a message that the next one replaces anyway is skipped. */
const BUSY_PENDING_BYTES = 1024 * 1024;

/** The largest message a client may send; `ws` would accept 100 MB. A Unity state is capped below that (ws/unity.ts). */
export const MAX_SOCKET_MESSAGE_BYTES = 8 * 1024 * 1024;

interface RawSocket {
    bufferedAmount?: number,
    ping?: () => void,
    on?: (event: "pong" | "ping", listener: () => void) => void
}

// the `ws` socket itself: crossws' own `peer.websocket` is a proxy its methods don't work through
function rawSocket(peer: Peer): RawSocket | undefined {
    return (peer as unknown as { _internal?: { ws?: RawSocket } })._internal?.ws;
}

function pendingBytes(peer: Peer): number {
    return rawSocket(peer)?.bufferedAmount ?? 0;
}

/** The client is not keeping up: skip what the next message makes obsolete. */
export function isSocketBusy(peer: Peer): boolean {
    return pendingBytes(peer) > BUSY_PENDING_BYTES;
}

/** Watches a socket until it closes. Call the returned function from the close handler. */
export function guardSocket(peer: Peer, intervalMs: number = PING_INTERVAL_MS): () => void {
    const socket = rawSocket(peer);
    let alive = true;
    const cutIfFlooded = () => {
        if (pendingBytes(peer) > MAX_PENDING_BYTES) peer.terminate();
    };
    socket?.on?.("pong", () => { alive = true; });
    // every ping is answered automatically, also to a client that never reads the answers
    socket?.on?.("ping", cutIfFlooded);

    const timer = setInterval(() => {
        if (socket?.ping && !alive) {
            peer.terminate();
            return;
        }
        cutIfFlooded();
        alive = false;
        try {
            socket?.ping?.();
        } catch {
            // closing already
        }
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
}
