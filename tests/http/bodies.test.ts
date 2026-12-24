// request bodies, responses and sockets must let go of everything when the other side goes away
import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { PassThrough, Readable } from "node:stream";
import type { H3Event } from "h3";
import type { Peer } from "crossws";
import { collectBody, multipartBoundary, parseMultipart } from "../../server/utils/requestBody";
import { readBodyUpTo } from "../../server/utils/upstreamBody";
import { streamResponse } from "../../server/utils/streamResponse";
import { guardSocket } from "../../server/utils/socketGuard";

const request = (stream: Readable) => stream as unknown as IncomingMessage;

describe("collectBody", () => {
    test("returns the whole body", async () => {
        const req = new PassThrough();
        const body = collectBody(request(req), 11);
        req.write("hello ");
        req.end("world");
        expect((await body).toString()).toBe("hello world");
    });

    test("ends when the client disconnects half way", async () => {
        const req = new PassThrough();
        const body = collectBody(request(req), 100);
        req.write("half");
        setTimeout(() => req.destroy(), 5);
        await expect(body).rejects.toThrow("Request aborted");
    });

    test("ends when the client was gone before anybody read", async () => {
        const req = new PassThrough();
        req.destroy();
        await expect(collectBody(request(req), 100)).rejects.toThrow("Request aborted");
    });

    test("stops at a refusal of the byte budget", async () => {
        const req = new PassThrough();
        const body = collectBody(request(req), 4, () => { throw new Error("full"); });
        req.end("data");
        await expect(body).rejects.toThrow("full");
    });
});

describe("parseMultipart", () => {
    const build = (parts: [string, Buffer][], boundary = "X") => Buffer.concat([
        ...parts.flatMap(([headers, data]) => [Buffer.from(`--${boundary}\r\n${headers}\r\n\r\n`), data, Buffer.from("\r\n")]),
        Buffer.from(`--${boundary}--\r\n`)
    ]);

    test("fields and binary files, with the bytes untouched", () => {
        // line breaks and something close to the boundary inside the file
        const file = Buffer.concat([Buffer.from([0, 255, 13, 10, 13, 10]), Buffer.from("\r\n--Y"), Buffer.from([13, 10])]);
        const parts = parseMultipart(build([
            [`Content-Disposition: form-data; name="title"`, Buffer.from("Été")],
            [`Content-Disposition: form-data; name="audio"; filename="a;b=c é.mp3"\r\nContent-Type: audio/mpeg`, file],
            [`Content-Disposition: form-data; name="empty"`, Buffer.alloc(0)]
        ]), "X");
        expect(parts.map((p) => [p.name, p.filename, p.type])).toEqual([
            ["title", undefined, undefined], ["audio", "a;b=c é.mp3", "audio/mpeg"], ["empty", undefined, undefined]
        ]);
        expect(parts[0]!.data.toString()).toBe("Été");
        expect(parts[1]!.data.equals(file)).toBe(true);
        expect(parts[2]!.data.length).toBe(0);
    });

    test("reads what FormData sends", async () => {
        const form = new FormData();
        form.append("mediaId", "42");
        form.append("image", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), "x.png");
        const sent = new Response(form);
        const boundary = multipartBoundary(sent.headers.get("content-type")!)!;
        const parts = parseMultipart(Buffer.from(await sent.arrayBuffer()), boundary);
        expect(parts.map((p) => p.name)).toEqual(["mediaId", "image"]);
        expect([...parts[1]!.data]).toEqual([1, 2, 3]);
        expect(parts[1]!.filename).toBe("x.png");
    });

    test("a cut-off part and garbage give nothing", () => {
        expect(parseMultipart(Buffer.from("--X\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nhalf"), "X")).toEqual([]);
        expect(parseMultipart(Buffer.from("nothing here"), "X")).toEqual([]);
        expect(parseMultipart(Buffer.alloc(0), "X")).toEqual([]);
    });

    test("a flood of parts is refused", () => {
        const many = build(Array.from({ length: 101 }, () => [`Content-Disposition: form-data; name="a"`, Buffer.from("1")] as [string, Buffer]));
        expect(() => parseMultipart(many, "X")).toThrow("Malformed");
    });

    test("boundary", () => {
        expect(multipartBoundary(`multipart/form-data; boundary="a b"; charset=utf-8`)).toBe("a b");
        expect(multipartBoundary("multipart/form-data; boundary=abc")).toBe("abc");
        expect(multipartBoundary("application/json")).toBeNull();
        expect(multipartBoundary(undefined)).toBeNull();
    });
});

describe("readBodyUpTo", () => {
    test("the body, or null past the limit, with or without a declared length", async () => {
        expect(Buffer.from((await readBodyUpTo(new Response("abc"), 3))!).toString()).toBe("abc");
        expect(await readBodyUpTo(new Response("abcd"), 3)).toBeNull();
        let cancelled = false;
        const endless = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1000)), cancel: () => { cancelled = true; } });
        expect(await readBodyUpTo(new Response(endless), 5000)).toBeNull();
        expect(cancelled).toBe(true);
    });
});

describe("streamResponse", () => {
    const eventFor = (res: PassThrough, method = "GET") =>
        ({ method, node: { req: {}, res: Object.assign(res, { socket: {}, headersSent: false, removeHeader: () => {} }) } }) as unknown as H3Event;

    test("a client that leaves closes the source and ends the handler", async () => {
        const res = new PassThrough({ highWaterMark: 1 });
        const source = new Readable({ read() { this.push(Buffer.alloc(1024)); } });
        const done = streamResponse(eventFor(res), source);
        setTimeout(() => res.destroy(), 5);
        await done;
        expect(source.destroyed).toBe(true);
    });

    test("a client already gone never opens the pipe", async () => {
        const res = new PassThrough();
        res.destroy();
        const source = Readable.from(["x"]);
        await streamResponse(eventFor(res), source);
        expect(source.destroyed).toBe(true);
    });

    test("a complete response, and a source that fails first", async () => {
        const res = new PassThrough();
        let text = "";
        res.on("data", (chunk) => { text += chunk; });
        await streamResponse(eventFor(res), Readable.from([Buffer.from("song")]));
        expect(text).toBe("song");

        const broken = new Readable({ read() { this.destroy(new Error("ENOENT")); } });
        await expect(streamResponse(eventFor(new PassThrough()), broken)).rejects.toThrow("ENOENT");
    });
});

describe("guardSocket", () => {
    let stop: (() => void) | undefined;
    afterEach(() => stop?.());

    function peerWith(answers: boolean, bufferedAmount = 0) {
        const ws = Object.assign(new EventEmitter(), { bufferedAmount, ping: () => { if (answers) ws.emit("pong"); } });
        const peer = { terminated: false, terminate() { this.terminated = true; }, _internal: { ws } };
        return peer as unknown as Peer & { terminated: boolean };
    }

    test("cuts a socket that stopped answering or reading, keeps one that answers", async () => {
        const alive = peerWith(true);
        const dead = peerWith(false);
        const flooded = peerWith(true, 100 * 1024 * 1024);
        const stops = [alive, dead, flooded].map((peer) => guardSocket(peer, 5));
        stop = () => stops.forEach((s) => s());
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect([alive.terminated, dead.terminated, flooded.terminated]).toEqual([false, true, true]);
    });
});
