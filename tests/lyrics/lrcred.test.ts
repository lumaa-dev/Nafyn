import { describe, expect, test } from "bun:test";
import { fetchLrcRed, lrcRedContact, lrcRedUserAgent, pickLrcRedHit } from "../../server/utils/lyrics/lrcred";

const TTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="en"><head><metadata><ttm:agent type="person" xml:id="v1"/></metadata></head><body dur="3:58.640"><div begin="19.764" end="30.000"><p begin="19.764" end="21.900" ttm:agent="v1"><span begin="19.764" end="20.105">When</span> <span begin="20.105" end="21.900">you</span></p><p begin="24.594" end="26.898" ttm:agent="v1"><span begin="24.594" end="26.898">Couldn't</span></p></div></body></tt>`;

const CREEP = {
	isrc: "GBAYE9200070", title: "Creep", artist: "Radiohead", album: "Pablo Honey", duration: 238.64,
	songwriters: ["Thom Yorke"], sync: "word", page: "https://lrc.red/s/GBAYE9200070",
};

/** Serves `routes` (path + query -> body; a missing route is a 404) and records what was asked, with which headers. */
function mockLrcRed(routes: Record<string, unknown>) {
	const asked: { path: string, userAgent: string | null }[] = [];
	const fetcher = (async (input: URL | string, init?: RequestInit) => {
		const url = new URL(String(input));
		const path = url.pathname + url.search;
		asked.push({ path, userAgent: new Headers(init?.headers).get("user-agent") });
		const body = routes[path];
		if (body === undefined) return new Response("not found", { status: 404 });
		return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
	}) as unknown as typeof fetch;
	return { fetcher, asked };
}

const UA = lrcRedUserAgent("ops@example.org", "1.0.0", "https://github.com/lumaa-dev/Nafyn");

describe("lrc.red", () => {
	test("the User-Agent names the app, a link and the operator's address", () => {
		expect(UA).toBe("Nafyn/1.0.0 (https://github.com/lumaa-dev/Nafyn; ops@example.org)");
	});

	test("no email address configured: no contact, so the provider stays off", () => {
		expect(lrcRedContact({})).toBeNull();
		expect(lrcRedContact({ NAFYN_PRIVACY_CONTACT: "https://example.org/contact" })).toBeNull();
		expect(lrcRedContact({ NAFYN_PRIVACY_CONTACT: "mailto:privacy@example.org" })).toBe("privacy@example.org");
		expect(lrcRedContact({ NAFYN_LRCRED_CONTACT: "lyrics@example.org", NAFYN_PRIVACY_CONTACT: "privacy@example.org" })).toBe("lyrics@example.org");
	});

	test("by ISRC: the track entry, then its TTML, credited with a link to the song's page", async () => {
		const { fetcher, asked } = mockLrcRed({ "/s/GBAYE9200070.json": CREEP, "/s/GBAYE9200070.ttml": TTML });
		const found = await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", isrc: "GB-AYE-92-00070", duration: 239 }, { userAgent: UA, fetch: fetcher });
		expect(found?.lyrics.filter((line) => !line.isInstrumental).map((line) => line.words.trim())).toEqual(["When you", "Couldn't"]);
		expect(found?.credit).toEqual({ text: "Lyrics from lrc.red", url: "https://lrc.red/s/GBAYE9200070", submitter: null });
		expect(found?.songwriters).toEqual(["Thom Yorke"]);
		expect(asked.map((a) => a.path)).toEqual(["/s/GBAYE9200070.json", "/s/GBAYE9200070.ttml"]);
		expect(asked.every((a) => a.userAgent === UA)).toBe(true);
	});

	test("without an ISRC it searches, and only takes the hit with the same title, artist and length", async () => {
		const hits = [
			{ isrc: "GBAYE9300465", title: "Creep (Acoustic)", artist: "Radiohead", duration: 258.64 },
			{ isrc: "QZFZ32115621", title: "Creep", artist: "Mirko Barbesino", duration: 238.6 },
			{ isrc: "GBAYE9200070", title: "Creep", artist: "Radiohead", duration: 238.64 },
		];
		const { fetcher, asked } = mockLrcRed({
			"/search.json?q=Creep%20Radiohead": { hits },
			"/s/GBAYE9200070.json": CREEP,
			"/s/GBAYE9200070.ttml": TTML,
		});
		const found = await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", duration: 238 }, { userAgent: UA, fetch: fetcher });
		expect(found?.credit.url).toBe("https://lrc.red/s/GBAYE9200070");
		expect(asked[0]!.path).toBe("/search.json?q=Creep%20Radiohead");
	});

	test("a hit is never picked without a length to compare, and a person's timing beats a model's", () => {
		const hits = [
			{ isrc: "AAAAA0000001", title: "Song", artist: "Band", duration: 200, byModel: true },
			{ isrc: "AAAAA0000002", title: "Song", artist: "Band", duration: 201 },
		];
		expect(pickLrcRedHit({ trackName: "Song", artistName: "Band" }, hits)).toBeNull();
		expect(pickLrcRedHit({ trackName: "Song", artistName: "Band", duration: 200 }, hits)?.isrc).toBe("AAAAA0000002");
		expect(pickLrcRedHit({ trackName: "Song", artistName: "Band", duration: 260 }, hits)).toBeNull();
	});

	test("untimed lyrics and an entry of another length are refused (LRCLIB, later in line, may have better)", async () => {
		const plain = mockLrcRed({ "/s/GBAYE9200070.json": { ...CREEP, sync: null }, "/s/GBAYE9200070.ttml": TTML });
		expect(await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", isrc: "GBAYE9200070", duration: 239 }, { userAgent: UA, fetch: plain.fetcher })).toBeNull();

		const longer = mockLrcRed({ "/s/GBAYE9200070.json": CREEP, "/s/GBAYE9200070.ttml": TTML });
		expect(await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", isrc: "GBAYE9200070", duration: 300 }, { userAgent: UA, fetch: longer.fetcher })).toBeNull();
	});

	test("a 404 or a network error is no lyrics, never a throw", async () => {
		const none = mockLrcRed({});
		expect(await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", isrc: "GBAYE9200070", duration: 239 }, { userAgent: UA, fetch: none.fetcher })).toBeNull();
		const broken = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
		expect(await fetchLrcRed({ trackName: "Creep", artistName: "Radiohead", duration: 239 }, { userAgent: UA, fetch: broken })).toBeNull();
	});
});
