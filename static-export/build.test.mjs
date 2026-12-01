import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { buildStatic } from "./build.mjs";
import { publicUrl, renderPortableText, withBase } from "./html.mjs";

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
