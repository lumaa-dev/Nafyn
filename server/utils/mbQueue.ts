// The one line every MusicBrainz request waits in, process-wide: a token bucket (a GCRA) refilled once per
// `minIntervalMs` and holding `burst` tokens - 1 by default, so never more than one request per interval.
// Two lanes: `interactive` (pages, search - someone is waiting) always goes before `bulk` (download pipeline,
// playlist imports, search refreshes), and inside a lane callers take turns per `key` (the user), so one
// account's 200-track import can't starve another account's album page.
//
// Only the waiting lives here. Retry, circuit breaker, single-flight and caching are the repository's
// (`musicbrainzRepository.ts`), which is the only caller. Pure: runs under `bun test`.

export type Lane = "interactive" | "bulk";

/** One fetch's place in the line; mutable so a bulk fetch someone now waits on can be promoted. */
export interface QueueTicket {
    lane: Lane,
    key: string
}

export interface MusicBrainzQueueOptions {
    minIntervalMs: number,
    /** Bucket size: how many requests may leave back to back after a quiet spell. */
    burst: number,
    /** An interactive request that would have to wait longer than this for its turn is refused. */
    maxQueueWaitMs: number,
    /** Same, for the bulk lane: nobody is staring at a spinner, so it may wait much longer. */
    maxBulkQueueWaitMs: number,
    now: () => number,
    sleep: (ms: number) => Promise<void>,
    /** The error a refused request is rejected with. */
    refused: () => Error
}

interface Waiter {
    ticket: QueueTicket,
    deadline: number,
    resolve: () => void,
    reject: (error: Error) => void
}

export class MusicBrainzQueue {
    // `nextSlot` is the theoretical arrival time of the next request, and a request may leave up to
    // `burstTolerance` ahead of it. Waiters are kept per lane, per key, in arrival order (a Map keeps
    // insertion order, which is what makes the round-robin)
    private nextSlot = 0;
    private readonly queues: Record<Lane, Map<string, Waiter[]>> = { interactive: new Map(), bulk: new Map() };
    private pumping = false;

    constructor(private readonly options: MusicBrainzQueueOptions) {}

    private get burstTolerance(): number {
        return (Math.max(1, Math.floor(this.options.burst)) - 1) * this.options.minIntervalMs;
    }

    private queued(lane: Lane): number {
        let count = 0;
        for (const waiters of this.queues[lane].values()) count += waiters.length;
        return count;
    }

    /**
     * Waits for this request's turn. A request whose turn is predictably further away than its lane allows is
     * refused up front; a bulk one overtaken by interactive traffic until its deadline passes is refused then.
     */
    async takeTurn(ticket: QueueTicket): Promise<void> {
        const now = this.options.now();
        if (now >= this.nextSlot - this.burstTolerance && this.queued("interactive") + this.queued("bulk") === 0) {
            this.nextSlot = Math.max(this.nextSlot, now) + this.options.minIntervalMs;
            return;
        }

        const ahead = this.queued("interactive") + (ticket.lane === "bulk" ? this.queued("bulk") : 0);
        const maxWait = ticket.lane === "bulk" ? this.options.maxBulkQueueWaitMs : this.options.maxQueueWaitMs;
        const expectedWait = Math.max(0, this.nextSlot - this.burstTolerance - now) + ahead * this.options.minIntervalMs;
        if (expectedWait > maxWait) throw this.options.refused();

        await new Promise<void>((resolve, reject) => {
            const lane = this.queues[ticket.lane];
            const waiters = lane.get(ticket.key) ?? [];
            waiters.push({ ticket, deadline: now + maxWait, resolve, reject });
            lane.set(ticket.key, waiters);
            void this.pump();
        });
    }

    /** Someone interactive now waits on a fetch that was queued as bulk: move it to the interactive lane. */
    promote(ticket: QueueTicket): void {
        ticket.lane = "interactive";
        for (const [key, waiters] of this.queues.bulk) {
            const index = waiters.findIndex((waiter) => waiter.ticket === ticket);
            if (index < 0) continue;
            const [waiter] = waiters.splice(index, 1);
            if (waiters.length === 0) this.queues.bulk.delete(key);
            const target = this.queues.interactive.get(key) ?? [];
            target.push({ ...waiter!, deadline: Math.min(waiter!.deadline, this.options.now() + this.options.maxQueueWaitMs) });
            this.queues.interactive.set(key, target);
            return;
        }
    }

    /** MusicBrainz said "slow down" (429/503): nobody leaves before it has had a breather, not just that caller. */
    backOff(retryAfterSeconds: number | undefined): void {
        const pause = Math.max((retryAfterSeconds ?? 0) * 1000, this.options.minIntervalMs * 2);
        this.nextSlot = Math.max(this.nextSlot, this.options.now() + pause + this.burstTolerance);
    }

    // releases one waiter per interval until nobody is left. The clock used for a turn is never earlier than the
    // slot it waited for, so a frozen test clock still moves forward.
    private async pump(): Promise<void> {
        if (this.pumping) return;
        this.pumping = true;
        try {
            while (this.queued("interactive") + this.queued("bulk") > 0) {
                let now = this.options.now();
                const opens = this.nextSlot - this.burstTolerance;
                if (now < opens) {
                    await this.options.sleep(opens - now);
                    now = Math.max(this.options.now(), opens);
                }
                const waiter = this.dequeue(now);
                if (!waiter) continue;
                this.nextSlot = Math.max(this.nextSlot, now) + this.options.minIntervalMs;
                waiter.resolve();
            }
        } finally {
            this.pumping = false;
        }
    }

    // the next waiter to go: interactive first, round-robin over keys; anyone past their deadline is refused
    private dequeue(now: number): Waiter | null {
        for (const laneName of ["interactive", "bulk"] as const) {
            const lane = this.queues[laneName];
            for (const [key, waiters] of lane) {
                lane.delete(key);
                const waiter = waiters.shift()!;
                // back of the line for this key's next request
                if (waiters.length > 0) lane.set(key, waiters);
                if (now > waiter.deadline) {
                    waiter.reject(this.options.refused());
                    return null;
                }
                return waiter;
            }
        }
        return null;
    }
}
