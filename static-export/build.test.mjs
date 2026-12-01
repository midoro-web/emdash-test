import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { buildStatic } from "./build.mjs";
import { publicUrl, renderPortableText, withBase } from "./html.mjs";
import { describeHeaders, describeResponse, parseHeaders } from "./http.mjs";
import { addNoIndex, createUrlMapper, rewriteDocument } from "./xserver.mjs";

test("portable text escapes text and drops unsafe links", () => {
	const html = renderPortableText([
		{
			_type: "block",
			style: "normal",
			markDefs: [{ _key: "bad", _type: "link", href: "javascript:alert(1)" }],
			children: [
				{ _type: "span", text: "<script>alert(1)</script>", marks: ["strong"] },
				{ _type: "span", text: "click", marks: ["bad"] },
			],
		},
		{
			_type: "htmlBlock",
			html: "<script>alert(1)</script>",
		},
	]);
	assert.match(html, /<strong>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/strong>/);
	assert.match(html, /<a href="#">click<\/a>/);
	assert.equal(html.includes("<script>"), false);
	assert.match(html, /<pre class="html-block"><code>&lt;script&gt;/);
});

test("sample build writes the list, posts, assets, and Apache files", async () => {
	const outDir = await mkdtemp(path.join(tmpdir(), "emdash-static-"));
	try {
		const result = await buildStatic({
			STATIC_OUT_DIR: outDir,
			SITE_TITLE: "テストサイト",
			SITE_LANG: "ja",
			SITE_URL: "https://example.com",
		});
		assert.equal(result.source, "sample");
		assert.equal(result.count, 4);

		const home = await readFile(path.join(outDir, "index.html"), "utf8");
		assert.match(home, /テストサイト/);
		assert.match(home, /公開したタイミングでデプロイする/);
		assert.equal(home.includes("下書きは出さない"), false);
		assert.match(home, /noindex/);

		const post = await readFile(path.join(outDir, "posts", "xserver-ni-dasu", "index.html"), "utf8");
		assert.match(post, /画像も同じディレクトリへ/);
		assert.match(post, /href="https:\/\/docs\.emdashcms\.com\/reference\/rest-api\/"/);
		assert.match(post, /src="\/assets\/media\/[a-f0-9]+\.svg"/);
		assert.equal(post.includes("cover.svg"), false);

		const css = await readFile(path.join(outDir, "assets", "site.css"), "utf8");
		assert.match(css, /--ink/);
		const htaccess = await readFile(path.join(outDir, ".htaccess"), "utf8");
		assert.match(htaccess, /ErrorDocument 404 \/404\.html/);
		await readFile(path.join(outDir, "sitemap.xml"), "utf8");
		await readFile(path.join(outDir, "rss.xml"), "utf8");
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
});

test("unsafe slugs are not written outside the output directory", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "emdash-input-"));
	const outDir = path.join(root, "out");
	const contentFile = path.join(root, "posts.json");
	await writeFile(
		contentFile,
		JSON.stringify([
			{
				id: "bad",
				slug: "../escape",
				status: "published",
				data: { title: "外に出る", content: "no" },
			},
			{
				id: "good",
				slug: "ok-post",
				status: "published",
				publishedAt: "2026-01-01T00:00:00.000Z",
				data: { title: "残る", content: "yes" },
			},
		]),
	);
	try {
		const result = await buildStatic({
			STATIC_OUT_DIR: outDir,
			EMDASH_CONTENT_FILE: contentFile,
			SITE_TITLE: "ファイル",
		});
		assert.equal(result.count, 1);
		const home = await readFile(path.join(outDir, "index.html"), "utf8");
		assert.match(home, /残る/);
		assert.equal(home.includes("外に出る"), false);
		await readFile(path.join(outDir, "posts", "ok-post", "index.html"), "utf8");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("subdirectory deploy keeps one /emdash-test prefix", async () => {
	const outDir = await mkdtemp(path.join(tmpdir(), "emdash-base-"));
	const site = "https://test-cyujo.com/emdash-test";
	try {
		await buildStatic({
			STATIC_OUT_DIR: outDir,
			SITE_BASE: "/emdash-test",
			SITE_URL: site,
			SITE_TITLE: "サブディレクトリ",
		});
		const home = await readFile(path.join(outDir, "index.html"), "utf8");
		assert.match(home, /href="\/emdash-test\/"/);
		assert.match(home, /href="\/emdash-test\/assets\/site\.css"/);
		assert.match(home, /href="\/emdash-test\/favicon\.svg"/);
		assert.match(home, /href="\/emdash-test\/posts\/xserver-ni-dasu\/"/);
		assert.match(home, /rel="canonical" href="https:\/\/test-cyujo\.com\/emdash-test\/"/);
		assert.equal(home.includes("/emdash-test/emdash-test"), false);

		const post = await readFile(path.join(outDir, "posts", "xserver-ni-dasu", "index.html"), "utf8");
		assert.match(post, /src="\/emdash-test\/assets\/media\/[a-f0-9]+\.svg"/);
		assert.match(post, /href="\/emdash-test\/posts\/"/);
		assert.match(post, /rel="canonical" href="https:\/\/test-cyujo\.com\/emdash-test\/posts\/xserver-ni-dasu\/"/);
		assert.match(post, /property="og:image" content="https:\/\/test-cyujo\.com\/emdash-test\/assets\/media\//);
		assert.match(post, /href="https:\/\/docs\.emdashcms\.com\/reference\/rest-api\/"/);
		assert.equal(post.includes("/emdash-test/emdash-test"), false);

		const missing = await readFile(path.join(outDir, "404.html"), "utf8");
		assert.match(missing, /href="\/emdash-test\/"/);
		const htaccess = await readFile(path.join(outDir, ".htaccess"), "utf8");
		assert.match(htaccess, /ErrorDocument 404 \/emdash-test\/404\.html/);

		const sitemap = await readFile(path.join(outDir, "sitemap.xml"), "utf8");
		assert.match(sitemap, /<loc>https:\/\/test-cyujo\.com\/emdash-test\/<\/loc>/);
		assert.match(sitemap, /<loc>https:\/\/test-cyujo\.com\/emdash-test\/posts\/xserver-ni-dasu\/<\/loc>/);
		assert.equal(sitemap.includes("/emdash-test/emdash-test"), false);
		const rss = await readFile(path.join(outDir, "rss.xml"), "utf8");
		assert.match(rss, /<link>https:\/\/test-cyujo\.com\/emdash-test\/<\/link>/);
		assert.equal(rss.includes("/emdash-test/emdash-test"), false);
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
});

test("root-relative content links pick up SITE_BASE once", () => {
	const html = renderPortableText(
		"See [the archive](/posts/) and [the docs](https://docs.emdashcms.com/).",
		(src) => src,
		(href) => withBase("/emdash-test", href),
	);
	assert.match(html, /href="\/emdash-test\/posts\/"/);
	assert.match(html, /href="https:\/\/docs\.emdashcms\.com\/"/);
	assert.equal(publicUrl("https://test-cyujo.com/emdash-test", "/emdash-test/posts/"), "https://test-cyujo.com/emdash-test/posts/");
});

test("CI refuses to publish the sample when the API is required", async () => {
	const outDir = await mkdtemp(path.join(tmpdir(), "emdash-required-"));
	try {
		await assert.rejects(
			() => buildStatic({ STATIC_OUT_DIR: outDir, EMDASH_REQUIRE_API: "1" }),
			/EMDASH_URL is required/,
		);
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
});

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

test("pages, taxonomy terms, and the menu are written under SITE_BASE", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "emdash-terms-"));
	const outDir = path.join(root, "out");
	const contentFile = path.join(root, "content.json");
	const terms = {
		category: [{ id: "cat1", slug: "notes", label: "ノート" }],
		tag: [{ id: "tag1", slug: "astro", label: "Astro" }],
		posts: [{ id: "bad", slug: "clash", label: "上書き" }],
	};
	await writeFile(
		contentFile,
		JSON.stringify({
			items: [
				{ id: "p1", slug: "first", status: "published", publishedAt: "2026-11-01", terms, data: { title: "一つ目", content: "本文" } },
				{ id: "p2", slug: "second", status: "published", publishedAt: "2026-11-02", terms: { tag: terms.tag }, data: { title: "二つ目", content: "本文" } },
			],
			pages: [{ id: "pg1", slug: "about", status: "published", data: { title: "このサイトについて", content: "紹介文" } }],
			taxonomies: [{ name: "tag", label: "Tags" }],
			menu: [
				{ id: "m3", sortOrder: 2, type: "taxonomy", referenceId: "tag1", label: "Astro" },
				{ id: "m1", sortOrder: 0, type: "custom", customUrl: "/", label: "ホーム" },
				{ id: "m2", sortOrder: 1, type: "page", referenceCollection: "pages", referenceId: "pg1", label: "About" },
				{ id: "m4", sortOrder: 3, type: "custom", customUrl: "javascript:alert(1)", label: "悪い" },
				{ id: "m5", sortOrder: 4, type: "page", referenceId: "missing", label: "消えた" },
			],
		}),
	);
	try {
		const result = await buildStatic({ STATIC_OUT_DIR: outDir, EMDASH_CONTENT_FILE: contentFile, SITE_BASE: "/emdash-test", SITE_URL: "https://example.com" });
		assert.equal(result.pages, 1);
		assert.equal(result.terms, 2);

		const about = await readFile(path.join(outDir, "pages", "about", "index.html"), "utf8");
		assert.match(about, /紹介文/);
		const tag = await readFile(path.join(outDir, "tag", "astro", "index.html"), "utf8");
		assert.match(tag, /一つ目[\s\S]*二つ目|二つ目[\s\S]*一つ目/);
		assert.match(tag, /<p class="eyebrow">タグ<\/p>/);
		const category = await readFile(path.join(outDir, "category", "notes", "index.html"), "utf8");
		assert.match(category, /一つ目/);
		assert.equal(category.includes("二つ目"), false);
		await assert.rejects(() => readFile(path.join(outDir, "posts", "clash", "index.html"), "utf8"));

		const post = await readFile(path.join(outDir, "posts", "first", "index.html"), "utf8");
		assert.match(post, /href="\/emdash-test\/category\/notes\/"/);
		assert.match(post, /href="\/emdash-test\/tag\/astro\/"/);
		const nav = post.match(/<nav class="mast__nav"[\s\S]*?<\/nav>/)[0];
		const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
		assert.deepEqual(hrefs, ["/emdash-test/", "/emdash-test/pages/about/", "/emdash-test/tag/astro/"]);

		const sitemap = await readFile(path.join(outDir, "sitemap.xml"), "utf8");
		assert.match(sitemap, /https:\/\/example\.com\/emdash-test\/pages\/about\//);
		assert.match(sitemap, /https:\/\/example\.com\/emdash-test\/category\/notes\//);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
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
