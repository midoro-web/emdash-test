import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { excerptOf, loadContent, preparePosts, sampleDir } from "./content.mjs";
import {
	escapeHtml,
	formatDate,
	pageDocument,
	readingMinutes,
	renderPortableText,
	resolvedImage,
	sitePath,
} from "./html.mjs";
import { localizeMedia } from "./media.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function iso(value) {
	if (!value) return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function text(env, name, fallback = "") {
	const value = env[name];
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function absolute(siteUrl, pathname) {
	if (!pathname || !siteUrl) return "";
	if (/^https?:\/\//i.test(pathname)) return pathname;
	const base = siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`;
	return new URL(pathname.replace(/^\//, ""), base).href;
}

function headerRecord(raw) {
	const result = {};
	if (!raw) return result;
	for (const line of String(raw).split("\n")) {
		const index = line.indexOf(":");
		if (index === -1) continue;
		const name = line.slice(0, index).trim();
		const value = line.slice(index + 1).trim();
		if (name) result[name] = value;
	}
	return result;
}

export async function buildStatic(env = process.env) {
	const outDir = path.resolve(env.STATIC_OUT_DIR || "dist-static");
	if (outDir === path.parse(outDir).root || outDir === process.cwd()) {
		throw new Error(`Refusing to write the static site to ${outDir}`);
	}

	const loaded = await loadContent(env);
	const posts = preparePosts(loaded.items);
	const base = text(env, "SITE_BASE").replace(/\/$/, "");
	const lang = text(env, "SITE_LANG", "ja");
	const timeZone = text(env, "SITE_TIMEZONE", loaded.site.timezone || "Asia/Tokyo");
	const siteTitle = text(env, "SITE_TITLE", loaded.site.title || "ノート");
	const tagline = text(env, "SITE_DESCRIPTION", loaded.site.tagline || "EmDash で書いた投稿の静的版");
	const siteUrl = text(env, "SITE_URL", loaded.site.url || "").replace(/\/$/, "");
	const sourceNote =
		loaded.source === "sample"
			? "これは同梱のサンプル記事です。EMDASH_URL を設定すると、公開中の投稿を書き出します。"
			: "";

	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });

	const resolveUrl = await localizeMedia(posts, {
		outDir,
		sampleDir,
		base,
		emdashUrl: text(env, "EMDASH_URL").replace(/\/$/, ""),
		token: text(env, "EMDASH_TOKEN"),
		headers: headerRecord(env.EMDASH_HEADERS),
	});

	await writeFile(path.join(outDir, "assets", "site.css"), await readFile(path.join(here, "site.css")));
	await writeFile(path.join(outDir, "favicon.svg"), await readFile(path.join(here, "favicon.svg")));

	const context = { lang, base, siteTitle, siteUrl, timeZone, sourceNote, resolveUrl, posts, tagline };
	await writeFile(path.join(outDir, "index.html"), renderHome(context));
	await mkdir(path.join(outDir, "posts"), { recursive: true });
	await writeFile(path.join(outDir, "posts", "index.html"), renderArchive(context));
	for (const post of posts) {
		const dir = path.join(outDir, "posts", post.slug);
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "index.html"), renderPost(post, context));
	}
	await writeFile(path.join(outDir, "404.html"), renderNotFound(context));
	await writeFile(path.join(outDir, ".htaccess"), renderHtaccess(base));
	await writeFile(path.join(outDir, "robots.txt"), "User-agent: *\nAllow: /\n");
	if (siteUrl) {
		await writeFile(path.join(outDir, "sitemap.xml"), renderSitemap(posts, context));
		await writeFile(path.join(outDir, "rss.xml"), renderRss(posts, context));
	}

	console.log(`Wrote ${posts.length} post(s) to ${outDir} (${loaded.source}).`);
	return { outDir, count: posts.length, source: loaded.source };
}

function renderHome(context) {
	const lead = context.posts
		.map((post) => postCard(post, context))
		.join("\n");
	const body = `
      <section class="wrap intro">
        <p class="eyebrow">Posts</p>
        <h1>${escapeHtml(context.siteTitle)}</h1>
        <p class="lede">${escapeHtml(context.tagline)}</p>
      </section>
      <section class="wrap" aria-labelledby="latest">
        <h2 id="latest" class="section-label">最新の投稿</h2>
        ${lead || `<p class="empty">公開された投稿はまだありません。</p>`}
      </section>`;
	return pageDocument({
		...shell(context),
		title: context.siteTitle,
		description: context.tagline,
		canonical: context.siteUrl ? `${context.siteUrl}${sitePath(context.base, "/")}` : "",
		robots: context.sourceNote ? "noindex" : "",
		body,
	});
}

function renderArchive(context) {
	const body = `
      <section class="wrap intro">
        <p class="eyebrow"><a href="${escapeHtml(sitePath(context.base, "/"))}">ホーム</a></p>
        <h1>すべての投稿</h1>
        <p class="lede">${context.posts.length} 件</p>
      </section>
      <section class="wrap">
        ${context.posts.map((post) => postCard(post, context)).join("\n") || `<p class="empty">公開された投稿はまだありません。</p>`}
      </section>`;
	return pageDocument({
		...shell(context),
		title: `すべての投稿 | ${context.siteTitle}`,
		description: context.tagline,
		canonical: context.siteUrl ? `${context.siteUrl}${sitePath(context.base, "/posts/")}` : "",
		robots: context.sourceNote ? "noindex" : "",
		body,
	});
}

function renderPost(post, context) {
	const href = sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`);
	const image = resolvedImage(post.image, context.resolveUrl);
	const published = formatDate(post.publishedAt, context.lang, context.timeZone);
	const minutes = readingMinutes(post.content);
	const description = post.seoDescription || excerptOf(post);
	const title = post.seoTitle || post.title;
	const authors = post.authors.length ? post.authors.join("、") : "";
	const bodyHtml = renderPortableText(post.content, context.resolveUrl);
	const body = `
      <article class="wrap post">
        <p class="eyebrow"><a href="${escapeHtml(sitePath(context.base, "/posts/"))}">すべての投稿</a></p>
        <header class="post__header">
          <h1>${escapeHtml(post.title)}</h1>
          ${post.excerpt ? `<p class="lede">${escapeHtml(post.excerpt)}</p>` : ""}
          <p class="meta">
            ${published ? `<time datetime="${escapeHtml(iso(post.publishedAt))}">${escapeHtml(published)}</time>` : ""}
            ${authors ? `<span>${escapeHtml(authors)}</span>` : ""}
            <span>${minutes} 分</span>
          </p>
        </header>
        ${
					image
						? `<figure class="hero"><img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}"></figure>`
						: ""
				}
        <div class="prose">${bodyHtml}</div>
      </article>`;
	const canonical = context.siteUrl ? `${context.siteUrl}${href}` : "";
	const robots = context.sourceNote || post.noIndex ? "noindex" : "";
	return pageDocument({
		...shell(context),
		title: `${title} | ${context.siteTitle}`,
		description,
		canonical,
		image: absolute(context.siteUrl, image?.src || ""),
		robots,
		kind: "post",
		body,
	});
}

function renderNotFound(context) {
	const body = `
      <section class="wrap intro">
        <p class="eyebrow">404</p>
        <h1>ページが見つかりません</h1>
        <p class="lede"><a href="${escapeHtml(sitePath(context.base, "/"))}">ホームへ戻る</a></p>
      </section>`;
	return pageDocument({
		...shell(context),
		title: `ページが見つかりません | ${context.siteTitle}`,
		description: "指定されたページはありません。",
		robots: "noindex",
		body,
	});
}

function postCard(post, context) {
	const href = sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`);
	const published = formatDate(post.publishedAt, context.lang, context.timeZone);
	return `<article class="entry">
        <p class="entry__date">${published ? `<time datetime="${escapeHtml(iso(post.publishedAt))}">${escapeHtml(published)}</time>` : ""}</p>
        <h3 class="entry__title"><a href="${escapeHtml(href)}">${escapeHtml(post.title)}</a></h3>
        ${post.excerpt ? `<p class="entry__excerpt">${escapeHtml(post.excerpt)}</p>` : ""}
      </article>`;
}

function shell(context) {
	return {
		lang: context.lang,
		base: context.base,
		siteTitle: context.siteTitle,
		sourceNote: context.sourceNote,
	};
}

function renderHtaccess(base) {
	const missing = sitePath(base, "/404.html");
	return `AddDefaultCharset UTF-8
DirectoryIndex index.html
Options -Indexes
ErrorDocument 404 ${missing}
`;
}

function renderSitemap(posts, context) {
	const urls = [sitePath(context.base, "/"), sitePath(context.base, "/posts/"), ...posts.map((post) => sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`))];
	const body = urls
		.map((pathname) => {
			const loc = `${context.siteUrl}${pathname}`;
			return `  <url><loc>${escapeHtml(loc)}</loc></url>`;
		})
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function renderRss(posts, context) {
	const channelLink = `${context.siteUrl}${sitePath(context.base, "/")}`;
	const items = posts
		.map((post) => {
			const link = `${context.siteUrl}${sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`)}`;
			const date = iso(post.publishedAt) ? new Date(post.publishedAt).toUTCString() : "";
			return `    <item>
      <title>${escapeHtml(post.title)}</title>
      <link>${escapeHtml(link)}</link>
      <guid>${escapeHtml(link)}</guid>
      ${date ? `<pubDate>${escapeHtml(date)}</pubDate>` : ""}
      <description>${escapeHtml(excerptOf(post))}</description>
    </item>`;
		})
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeHtml(context.siteTitle)}</title>
    <link>${escapeHtml(channelLink)}</link>
    <description>${escapeHtml(context.tagline)}</description>
${items}
  </channel>
</rss>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	buildStatic().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
