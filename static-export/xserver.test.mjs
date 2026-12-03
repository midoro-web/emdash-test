import assert from "node:assert/strict";
import test from "node:test";

import { describeHeaders, describeResponse, parseHeaders } from "./http.mjs";
import { addNoIndex, createUrlMapper, rewriteDocument } from "./xserver.mjs";

test("EMDASH_HEADERS accepts CRLF, a pasted backslash-n, padding, and quotes", () => {
	const expected = { "CF-Access-Client-Id": "abc.access", "CF-Access-Client-Secret": "s3cret" };
	const quiet = () => {};
	assert.deepEqual(parseHeaders("CF-Access-Client-Id: abc.access\r\nCF-Access-Client-Secret: s3cret\r\n", quiet), expected);
	assert.deepEqual(parseHeaders("CF-Access-Client-Id: abc.access\nCF-Access-Client-Secret: s3cret", quiet), expected);
	assert.deepEqual(parseHeaders("﻿  CF-Access-Client-Id :  abc.access  \n\n CF-Access-Client-Secret: \"s3cret\" ", quiet), expected);

	const warnings = [];
	assert.deepEqual(parseHeaders("not a header\nBad Name: x", (message) => warnings.push(message)), {});
	assert.equal(warnings.length, 2);
	assert.equal(warnings.join("").includes(": x"), false);

	const summary = describeHeaders({ "CF-Access-Client-Id": "abc", "X-Other": "s3cret" });
	assert.match(summary, /does not end in \.access/);
	assert.match(summary, /CF-Access-Client-Secret is missing/);
	assert.equal(summary.includes("s3cret"), false);
});

test("a 403 report tells Cloudflare Access apart from the EmDash API", async () => {
	const request = new Request("https://cms.example.com/_emdash/api/content/posts?limit=1", {
		headers: { Authorization: "Bearer ec_pat_secret", "CF-Access-Client-Secret": "s3cret" },
	});
	const access = await describeResponse(
		request,
		new Response("<html><title>Forbidden</title>cloudflareaccess.com</html>", {
			status: 403,
			headers: { "cf-mitigated": "challenge", "content-type": "text/html", "set-cookie": "CF_Authorization=jwt" },
		}),
	);
	assert.match(access, /HTTP 403/);
	assert.match(access, /cf-mitigated: challenge/);
	assert.match(access, /source: Cloudflare Access/);
	assert.equal(/ec_pat_secret|s3cret|CF_Authorization|limit=1/.test(access), false);

	const api = await describeResponse(
		request,
		new Response(JSON.stringify({ error: { code: "INSUFFICIENT_SCOPE", message: "no" } }), {
			status: 403,
			headers: { "content-type": "application/json" },
		}),
	);
	assert.match(api, /source: EmDash API \(error code INSUFFICIENT_SCOPE\)/);
});

test("the Xserver pass moves site URLs under the base and localizes media", () => {
	const media = new Set();
	const mapUrl = createUrlMapper({
		base: "/emdash-test",
		siteOrigin: "https://test-cyujo.com",
		emdashUrl: "https://cms.example.workers.dev",
		media,
	});
	const html = [
		'<a href="/posts">p</a>',
		'<a href="/emdash-test/tag/x">t</a>',
		'<img src="/_emdash/api/media/file/01ABC.jpg" srcset="/_emdash/api/media/file/01ABC.jpg 1x, /a.png 2x">',
		'<meta property="og:image" content="https://test-cyujo.com/_emdash/api/media/file/01ABC.jpg">',
		'<a href="/_emdash/admin">admin</a>',
		'<a href="//cdn.example.com/x">cdn</a><a href="https://other.example/x">o</a>',
		"<link>https://test-cyujo.com/posts/hello</link>",
	].join("");
	const out = rewriteDocument(html, mapUrl, "https://test-cyujo.com");
	assert.match(out, /href="\/emdash-test\/posts"/);
	assert.match(out, /href="\/emdash-test\/tag\/x"/);
	assert.equal(out.includes("/emdash-test/emdash-test"), false);
	assert.match(out, /src="\/emdash-test\/media\/01ABC\.jpg"/);
	assert.match(out, /srcset="\/emdash-test\/media\/01ABC\.jpg 1x, \/emdash-test\/a\.png 2x"/);
	assert.match(out, /content="https:\/\/test-cyujo\.com\/emdash-test\/media\/01ABC\.jpg"/);
	assert.match(out, /href="https:\/\/cms\.example\.workers\.dev\/_emdash\/admin"/);
	assert.match(out, /href="\/\/cdn\.example\.com\/x"/);
	assert.match(out, /href="https:\/\/other\.example\/x"/);
	assert.match(out, /<link>https:\/\/test-cyujo\.com\/emdash-test\/posts\/hello<\/link>/);
	assert.deepEqual([...media], ["01ABC.jpg"]);
	assert.equal(rewriteDocument(out, mapUrl, "https://test-cyujo.com"), out);
});

test("the Xserver pass adds noindex only where no robots tag exists", () => {
	assert.match(addNoIndex("<html><head><title>x</title></head></html>"), /<head><meta name="robots" content="noindex, nofollow"><title>/);
	const staged = '<html><head><meta name="robots" content="noindex, nofollow"></head></html>';
	assert.equal(addNoIndex(staged), staged);
});

test("the Xserver pass replaces Astro image endpoint URLs with local media", () => {
	const media = new Set();
	const mapUrl = createUrlMapper({ base: "/emdash-test", siteOrigin: "https://test-cyujo.com", emdashUrl: "", media });
	const endpoint = "/emdash-test/_image?href=https%3A%2F%2Ftest-cyujo.com%2F_emdash%2Fapi%2Fmedia%2Ffile%2F01XYZ.jpg&amp;w=1200&amp;h=800";
	const html = `<img src="${endpoint}" srcset="${endpoint} 640w, ${endpoint} 1200w">`;
	const out = rewriteDocument(html, mapUrl, "https://test-cyujo.com");
	assert.equal(out, '<img src="/emdash-test/media/01XYZ.jpg" srcset="/emdash-test/media/01XYZ.jpg 640w, /emdash-test/media/01XYZ.jpg 1200w">');
	assert.deepEqual([...media], ["01XYZ.jpg"]);
});

test("the sync check spots entries published, changed, or unpublished since the deploy", async () => {
	const { compare, fetchPublished } = await import("./sync.mjs");
	const pages = {
		posts: [
			{ items: [{ id: "p1", slug: "first", status: "published", liveRevisionId: "r1" }], nextCursor: "c2" },
			{ items: [{ id: "p2", slug: "second", status: "published", liveRevisionId: "r9" }] },
		],
	};
	const api = {
		list: async (collection, { cursor }) => {
			if (!pages[collection]) throw Object.assign(new Error("not found"), { status: 404 });
			return cursor ? pages[collection][1] : pages[collection][0];
		},
	};
	const current = await fetchPublished(api);
	assert.deepEqual(current.map((entry) => `${entry.collection}/${entry.id}@${entry.revision}`), ["posts/p1@r1", "posts/p2@r9"]);

	const deployed = [
		{ collection: "posts", id: "p1", slug: "first", revision: "r1" },
		{ collection: "posts", id: "p2", slug: "second", revision: "r2" },
		{ collection: "pages", id: "a1", slug: "about", revision: "r5" },
	];
	const result = compare(deployed, [...current, { collection: "posts", id: "p3", slug: "third", revision: "r1" }]);
	assert.equal(result.stale, true);
	assert.deepEqual(result.changed.map((entry) => entry.id), ["p2"]);
	assert.deepEqual(result.removed.map((entry) => entry.id), ["a1"]);
	assert.deepEqual(result.added.map((entry) => entry.id), ["p3"]);
	assert.equal(compare(current, current).stale, false);
});
