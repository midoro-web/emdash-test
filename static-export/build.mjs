import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { excerptOf, loadContent, preparePosts, sampleDir } from "./content.mjs";
import {
	escapeHtml,
	formatDate,
	pageDocument,
	publicUrl,
	readingMinutes,
	renderPortableText,
	resolvedImage,
	safeHref,
	sitePath,
	withBase,
} from "./html.mjs";
import { parseHeaders } from "./http.mjs";
import { localizeMedia } from "./media.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// Top-level directories the export already writes. A taxonomy with one of
// these names would overwrite them, so it gets no pages.
const RESERVED = new Set(["assets", "pages", "posts"]);
const TAXONOMY_LABELS = { category: "カテゴリ", tag: "タグ" };

function iso(value) {
	if (!value) return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function text(env, name, fallback = "") {
	const value = env[name];
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export async function buildStatic(env = process.env) {
	const outDir = path.resolve(env.STATIC_OUT_DIR || "dist-static");
	if (outDir === path.parse(outDir).root || outDir === process.cwd()) {
		throw new Error(`Refusing to write the static site to ${outDir}`);
	}

	const loaded = await loadContent(env);
	const posts = preparePosts(loaded.items);
	const pages = preparePosts(loaded.pages || []);
	const taxonomies = groupTerms(posts, loaded.taxonomies || []);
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
	// Search engines are kept out until SITE_ALLOW_INDEXING=1 is set at launch.
	const noIndex = Boolean(sourceNote) || !allowIndexing(env);

	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });

	const resolveUrl = await localizeMedia([...posts, ...pages], {
		outDir,
		sampleDir,
		base,
		emdashUrl: text(env, "EMDASH_URL").replace(/\/$/, ""),
		token: text(env, "EMDASH_TOKEN"),
		headers: parseHeaders(env.EMDASH_HEADERS, () => {}),
	});

	await writeFile(path.join(outDir, "assets", "site.css"), await readFile(path.join(here, "site.css")));
	await writeFile(path.join(outDir, "favicon.svg"), await readFile(path.join(here, "favicon.svg")));

	const context = { lang, base, siteTitle, siteUrl, timeZone, sourceNote, noIndex, resolveUrl, posts, pages, taxonomies, tagline };
	context.nav = menuLinks(loaded.menu, context);
	await writeFile(path.join(outDir, "index.html"), renderHome(context));
	await mkdir(path.join(outDir, "posts"), { recursive: true });
	await writeFile(path.join(outDir, "posts", "index.html"), renderArchive(context));
	for (const post of posts) {
		const dir = path.join(outDir, "posts", post.slug);
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "index.html"), renderPost(post, context));
	}
	for (const page of pages) {
		const dir = path.join(outDir, "pages", page.slug);
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "index.html"), renderPage(page, context));
	}
	for (const taxonomy of taxonomies) {
		for (const term of taxonomy.terms) {
			const dir = path.join(outDir, taxonomy.name, term.slug);
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, "index.html"), renderTerm(taxonomy, term, context));
		}
	}
	await writeFile(path.join(outDir, "404.html"), renderNotFound(context));
	await writeFile(path.join(outDir, ".htaccess"), renderHtaccess(base, noIndex));
	await writeFile(path.join(outDir, "robots.txt"), "User-agent: *\nAllow: /\n");
	if (siteUrl) {
		await writeFile(path.join(outDir, "sitemap.xml"), renderSitemap(posts, context));
		await writeFile(path.join(outDir, "rss.xml"), renderRss(posts, context));
	}

	const termCount = taxonomies.reduce((sum, taxonomy) => sum + taxonomy.terms.length, 0);
	console.log(
		`Wrote ${posts.length} post(s), ${pages.length} page(s), and ${termCount} term page(s) to ${outDir} (${loaded.source}).`,
	);
	return { outDir, count: posts.length, pages: pages.length, terms: termCount, source: loaded.source };
}

/** Collect the terms that published posts use, each with its posts. */
function groupTerms(posts, definitions) {
	const labels = new Map(definitions.map((taxonomy) => [taxonomy.name, taxonomy.label]));
	const groups = new Map();
	for (const post of posts) {
		for (const [name, terms] of Object.entries(post.terms)) {
			if (RESERVED.has(name) || !/^[a-z0-9_-]+$/i.test(name)) continue;
			if (!groups.has(name)) groups.set(name, new Map());
			const group = groups.get(name);
			for (const term of terms) {
				if (!group.has(term.slug)) group.set(term.slug, { ...term, posts: [] });
				group.get(term.slug).posts.push(post);
			}
		}
	}
	return [...groups].map(([name, terms]) => ({
		name,
		label: TAXONOMY_LABELS[name] || labels.get(name) || name,
		terms: [...terms.values()].sort((a, b) => a.label.localeCompare(b.label, "ja")),
	}));
}

function postPath(context, post) {
	return sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`);
}

function pagePath(context, page) {
	return sitePath(context.base, `/pages/${encodeURIComponent(page.slug)}/`);
}

function termPath(context, taxonomy, term) {
	return sitePath(context.base, `/${encodeURIComponent(taxonomy)}/${encodeURIComponent(term.slug)}/`);
}

/**
 * Resolve the EmDash menu into header links. Custom URLs, posts, pages,
 * and taxonomy terms are supported. An item that does not point at a page
 * in this export is left out, and with no menu the header links to the
 * post list.
 */
function menuLinks(items, context) {
	const top = (Array.isArray(items) ? items : [])
		.filter((item) => item && !item.parentId)
		.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
	const links = [];
	for (const item of top) {
		const label = typeof item.label === "string" ? item.label.trim() : "";
		const href = menuHref(item, context);
		if (label && href) links.push({ label, href });
	}
	return links;
}

function menuHref(item, context) {
	// A content reference holds the entry's id or its translation group.
	const matches = (entry) => entry.id === item.referenceId || (entry.translationGroup && entry.translationGroup === item.referenceId);
	if (item.type === "custom" || (!item.referenceId && item.customUrl)) return customHref(item.customUrl, context.base);
	if (item.type === "taxonomy") {
		for (const taxonomy of context.taxonomies) {
			const term = taxonomy.terms.find(matches);
			if (term) return termPath(context, taxonomy.name, term);
		}
		return "";
	}
	const post = context.posts.find(matches);
	if (post) return postPath(context, post);
	const page = context.pages.find(matches);
	return page ? pagePath(context, page) : "";
}

/** A root-relative URL gets the subdirectory, and a directory gets a trailing slash. */
function customHref(url, base) {
	const href = safeHref(url || "");
	if (href === "#") return "";
	if (!href.startsWith("/")) return href;
	const [, pathname, suffix] = href.match(/^([^?#]*)(.*)$/);
	const directory = pathname.endsWith("/") || path.posix.extname(pathname) ? pathname : `${pathname}/`;
	return withBase(base, `${directory}${suffix}`);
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
		canonical: publicUrl(context.siteUrl, sitePath(context.base, "/")),
		robots: context.noIndex ? "noindex" : "",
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
		canonical: publicUrl(context.siteUrl, sitePath(context.base, "/posts/")),
		robots: context.noIndex ? "noindex" : "",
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
	const bodyHtml = renderPortableText(post.content, context.resolveUrl, (href) => withBase(context.base, href));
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
          ${termLinks(post, context)}
        </header>
        ${
					image
						? `<figure class="hero"><img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}"></figure>`
						: ""
				}
        <div class="prose">${bodyHtml}</div>
      </article>`;
	const canonical = publicUrl(context.siteUrl, href);
	const robots = context.noIndex || post.noIndex ? "noindex" : "";
	return pageDocument({
		...shell(context),
		title: `${title} | ${context.siteTitle}`,
		description,
		canonical,
		image: publicUrl(context.siteUrl, image?.src || ""),
		robots,
		kind: "post",
		body,
	});
}

function termLinks(post, context) {
	const links = context.taxonomies.flatMap((taxonomy) =>
		(post.terms[taxonomy.name] || []).map(
			(term) =>
				`<a class="term" href="${escapeHtml(termPath(context, taxonomy.name, term))}"><span class="term__kind">${escapeHtml(taxonomy.label)}</span>${escapeHtml(term.label)}</a>`,
		),
	);
	return links.length ? `<p class="terms">${links.join("")}</p>` : "";
}

function renderPage(page, context) {
	const bodyHtml = renderPortableText(page.content, context.resolveUrl, (href) => withBase(context.base, href));
	const body = `
      <article class="wrap post">
        <header class="post__header">
          <h1>${escapeHtml(page.title)}</h1>
        </header>
        <div class="prose">${bodyHtml}</div>
      </article>`;
	return pageDocument({
		...shell(context),
		title: `${page.seoTitle || page.title} | ${context.siteTitle}`,
		description: page.seoDescription || excerptOf(page),
		canonical: publicUrl(context.siteUrl, pagePath(context, page)),
		robots: context.noIndex || page.noIndex ? "noindex" : "",
		body,
	});
}

function renderTerm(taxonomy, term, context) {
	const body = `
      <section class="wrap intro">
        <p class="eyebrow">${escapeHtml(taxonomy.label)}</p>
        <h1>${escapeHtml(term.label)}</h1>
        <p class="lede">${term.posts.length} 件</p>
      </section>
      <section class="wrap">
        ${term.posts.map((post) => postCard(post, context)).join("\n")}
      </section>`;
	return pageDocument({
		...shell(context),
		title: `${taxonomy.label}: ${term.label} | ${context.siteTitle}`,
		description: `${taxonomy.label}「${term.label}」の投稿`,
		canonical: publicUrl(context.siteUrl, termPath(context, taxonomy.name, term)),
		robots: context.noIndex ? "noindex" : "",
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
		nav: context.nav,
	};
}

export function allowIndexing(env) {
	return env.SITE_ALLOW_INDEXING === "1" || env.SITE_ALLOW_INDEXING === "true";
}

/**
 * The X-Robots-Tag header also covers files without a robots meta tag,
 * such as rss.xml, the sitemap, and images.
 */
export function renderHtaccess(base, noIndex) {
	const missing = sitePath(base, "/404.html");
	const robots = noIndex
		? `<IfModule mod_headers.c>
Header set X-Robots-Tag "noindex, nofollow"
</IfModule>
`
		: "";
	return `AddDefaultCharset UTF-8
DirectoryIndex index.html
Options -Indexes
ErrorDocument 404 ${missing}
${robots}`;
}

function renderSitemap(posts, context) {
	const urls = [
		sitePath(context.base, "/"),
		sitePath(context.base, "/posts/"),
		...posts.map((post) => postPath(context, post)),
		...context.pages.map((page) => pagePath(context, page)),
		...context.taxonomies.flatMap((taxonomy) => taxonomy.terms.map((term) => termPath(context, taxonomy.name, term))),
	];
	const body = urls
		.map((pathname) => {
			const loc = publicUrl(context.siteUrl, pathname);
			return `  <url><loc>${escapeHtml(loc)}</loc></url>`;
		})
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function renderRss(posts, context) {
	const channelLink = publicUrl(context.siteUrl, sitePath(context.base, "/"));
	const items = posts
		.map((post) => {
			const link = publicUrl(context.siteUrl, sitePath(context.base, `/posts/${encodeURIComponent(post.slug)}/`));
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
