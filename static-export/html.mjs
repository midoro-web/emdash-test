const HEADING_STYLES = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

export function escapeHtml(value) {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

export function normalizeBase(base) {
	const value = String(base || "").trim();
	if (!value || value === "/") return "";
	const withLeading = value.startsWith("/") ? value : `/${value}`;
	return withLeading.replace(/\/+$/, "");
}

/** Root path for a page or asset. `base` is the subdirectory, such as `/emdash-test`. */
export function sitePath(base, pathname) {
	const prefix = normalizeBase(base);
	const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
	if (prefix && (path === prefix || path.startsWith(`${prefix}/`))) return path;
	const joined = `${prefix}${path}`;
	return joined || "/";
}

/**
 * Prefix a root-relative content link with the subdirectory.
 * Absolute http(s) links and in-page hashes are left alone.
 */
export function withBase(base, href) {
	const prefix = normalizeBase(base);
	if (!prefix || typeof href !== "string") return href;
	if (!href.startsWith("/") || href.startsWith("//")) return href;
	if (href === prefix || href.startsWith(`${prefix}/`)) return href;
	return `${prefix}${href}`;
}

/**
 * Public URL for canonical, Open Graph, sitemap, and RSS.
 * `pathname` is a domain-root path (`/emdash-test/posts/…`). A path that
 * starts with `/` replaces the path of `siteUrl`, so a SITE_URL that already
 * ends in `/emdash-test` is not doubled.
 */
export function publicUrl(siteUrl, pathname) {
	if (!pathname || !siteUrl) return "";
	if (/^https?:\/\//i.test(pathname)) return pathname;
	const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
	return new URL(path, siteUrl).href;
}

export function safeSlug(slug) {
	if (typeof slug !== "string") return null;
	const value = slug.trim();
	if (!value || value.length > 180) return null;
	if (value === "." || value === "..") return null;
	if (/[\\/\u0000]/.test(value) || value.includes("..")) return null;
	return value;
}

/**
 * Allow only URLs a browser should follow from this static site.
 * javascript:, data:, and protocol-relative URLs are dropped.
 */
export function safeHref(value) {
	if (typeof value !== "string") return "#";
	const trimmed = value.trim();
	if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return "#";
	if (trimmed.startsWith("#") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
		if (trimmed.startsWith("//")) return "#";
		return trimmed;
	}
	try {
		const url = new URL(trimmed);
		if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" || url.protocol === "tel:") {
			return trimmed;
		}
	} catch {
		return "#";
	}
	return "#";
}

export function plainText(value) {
	if (value == null) return "";
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(plainText).join(" ");
	if (typeof value === "object") {
		if (typeof value.text === "string") return value.text;
		if (typeof value.code === "string") return value.code;
		if (Array.isArray(value.children)) return plainText(value.children);
		if (Array.isArray(value.rows)) return plainText(value.rows);
		if (Array.isArray(value.cells)) return plainText(value.cells);
		if (Array.isArray(value.content)) return plainText(value.content);
	}
	return "";
}

export function readingMinutes(value) {
	const text = plainText(value).replace(/\s+/g, "");
	if (!text) return 1;
	return Math.max(1, Math.round(text.length / 400));
}

function headingId(text, used) {
	const base =
		text
			.trim()
			.toLowerCase()
			.replace(/\s+/g, "-")
			.replace(/[^\p{L}\p{N}-]/gu, "")
			.slice(0, 60) || "section";
	let id = base;
	let n = 2;
	while (used.has(id)) {
		id = `${base}-${n}`;
		n += 1;
	}
	used.add(id);
	return id;
}

function renderChildren(children, markDefs, rewriteHref) {
	if (!Array.isArray(children)) return "";
	return children
		.map((child) => {
			if (!child || typeof child !== "object") return "";
			const text = typeof child.text === "string" ? child.text : "";
			const withBreaks = escapeHtml(text).replaceAll("\n", "<br>");
			return applyMarks(withBreaks, child.marks, markDefs, rewriteHref);
		})
		.join("");
}

function hrefFor(href, rewriteHref) {
	const safe = safeHref(href);
	if (!safe || safe === "#") return safe;
	return rewriteHref(safe);
}

function applyMarks(html, marks, markDefs, rewriteHref) {
	if (!Array.isArray(marks)) return html;
	let rendered = html;
	for (const mark of marks) {
		if (mark === "strong") rendered = `<strong>${rendered}</strong>`;
		else if (mark === "em") rendered = `<em>${rendered}</em>`;
		else if (mark === "code") rendered = `<code>${rendered}</code>`;
		else if (mark === "underline") rendered = `<u>${rendered}</u>`;
		else if (mark === "strike-through" || mark === "strikethrough") rendered = `<s>${rendered}</s>`;
		else {
			const def = Array.isArray(markDefs) ? markDefs.find((item) => item && item._key === mark) : undefined;
			const href = def && typeof def.href === "string" ? def.href : "";
			if (href) rendered = `<a href="${escapeHtml(hrefFor(href, rewriteHref))}">${rendered}</a>`;
		}
	}
	return rendered;
}

function imageSource(value) {
	if (!value || typeof value !== "object") return null;
	if (value.$media && typeof value.$media === "object") {
		return imageSource({ ...value.$media, alt: value.alt || value.$media.alt });
	}
	const alt = typeof value.alt === "string" ? value.alt : "";
	const direct = [value.src, value.url, value.asset?.url, value.asset?.src].find((item) => typeof item === "string" && item);
	if (direct) return { src: direct, alt: alt || (typeof value.caption === "string" ? value.caption : "") };
	const key =
		(typeof value.meta?.storageKey === "string" && value.meta.storageKey) ||
		(typeof value.asset?._ref === "string" && value.asset._ref) ||
		"";
	if (key) return { src: `/_emdash/api/media/file/${encodeURIComponent(key)}`, alt };
	return null;
}

function renderImage(value, resolveUrl) {
	const image = imageSource(value);
	if (!image) return "";
	const src = resolveUrl ? resolveUrl(image.src) : image.src;
	if (!src) return "";
	const caption = typeof value.caption === "string" ? value.caption : "";
	return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(image.alt)}" loading="lazy">${
		caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""
	}</figure>`;
}

function renderTable(block) {
	if (!Array.isArray(block.rows)) return "";
	const rows = block.rows
		.map((row) => {
			const cells = Array.isArray(row?.cells) ? row.cells : Array.isArray(row) ? row : [];
			const inner = cells
				.map((cell) => {
					const header = cell?.isHeader === true;
					const tag = header ? "th" : "td";
					const content = Array.isArray(cell?.content)
						? renderChildren(cell.content, cell.markDefs)
						: escapeHtml(plainText(cell));
					return `<${tag}>${content}</${tag}>`;
				})
				.join("");
			return `<tr>${inner}</tr>`;
		})
		.join("");
	return `<div class="table-wrap"><table>${rows}</table></div>`;
}

function renderOne(block, resolveUrl, usedIds, rewriteHref) {
	if (!block || typeof block !== "object") return "";
	if (block._type === "image") return renderImage(block, resolveUrl);
	if (block._type === "gallery" && Array.isArray(block.images)) {
		return `<div class="gallery">${block.images.map((image) => renderImage(image, resolveUrl)).join("")}</div>`;
	}
	if (block._type === "code") {
		const language = typeof block.language === "string" ? block.language.replace(/[^a-z0-9_+-]/gi, "") : "";
		return `<pre><code${language ? ` class="language-${language}"` : ""}>${escapeHtml(block.code || "")}</code></pre>`;
	}
	if (block._type === "htmlBlock") {
		return `<pre class="html-block"><code>${escapeHtml(block.html || "")}</code></pre>`;
	}
	if (block._type === "iframe") {
		const src = typeof block.src === "string" ? block.src.trim() : "";
		let allowed = "";
		try {
			const url = new URL(src);
			if (url.protocol === "https:") allowed = url.href;
		} catch {
			allowed = "";
		}
		if (!allowed) return "";
		const title = typeof block.title === "string" ? block.title : "埋め込み";
		return `<figure class="embed"><iframe src="${escapeHtml(allowed)}" title="${escapeHtml(title)}" loading="lazy" sandbox="" referrerpolicy="no-referrer"></iframe></figure>`;
	}
	if (block._type === "table") return renderTable(block);
	if (block._type !== "block") {
		const text = plainText(block.children || block.text || "");
		return text ? `<p>${escapeHtml(text)}</p>` : "";
	}
	const inner = renderChildren(block.children, block.markDefs, rewriteHref);
	const style = typeof block.style === "string" ? block.style : "normal";
	if (HEADING_STYLES.has(style)) {
		const id = headingId(plainText(block.children), usedIds);
		return `<${style} id="${id}">${inner}</${style}>`;
	}
	if (style === "blockquote") return `<blockquote><p>${inner}</p></blockquote>`;
	return `<p>${inner}</p>`;
}

export function renderPortableText(value, resolveUrl = (src) => src, rewriteHref = (href) => href) {
	if (value == null) return "";
	if (typeof value === "string") return renderMarkdown(value, resolveUrl, rewriteHref);
	if (!Array.isArray(value)) return "";
	const usedIds = new Set();
	let html = "";
	let index = 0;
	while (index < value.length) {
		const block = value[index];
		const listKind = block?._type === "block" && block.listItem ? (block.listItem === "number" ? "ol" : "ul") : "";
		if (listKind) {
			const items = [];
			while (index < value.length) {
				const item = value[index];
				const kind = item?._type === "block" && item.listItem ? (item.listItem === "number" ? "ol" : "ul") : "";
				if (kind !== listKind) break;
				items.push(`<li>${renderChildren(item.children, item.markDefs, rewriteHref)}</li>`);
				index += 1;
			}
			html += `<${listKind}>${items.join("")}</${listKind}>`;
			continue;
		}
		html += renderOne(block, resolveUrl, usedIds, rewriteHref);
		index += 1;
	}
	return html;
}

export function renderMarkdown(source, resolveUrl = (src) => src, rewriteHref = (href) => href) {
	const lines = String(source).replace(/\r\n/g, "\n").split("\n");
	let html = "";
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line.trim() === "") {
			index += 1;
			continue;
		}
		if (line.startsWith("```")) {
			const language = line.slice(3).trim().replace(/[^a-z0-9_+-]/gi, "");
			const buf = [];
			index += 1;
			while (index < lines.length && !lines[index].startsWith("```")) {
				buf.push(lines[index]);
				index += 1;
			}
			if (index < lines.length) index += 1;
			html += `<pre><code${language ? ` class="language-${language}"` : ""}>${escapeHtml(buf.join("\n"))}</code></pre>`;
			continue;
		}
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			html += `<h${heading[1].length}>${renderInline(heading[2], resolveUrl, rewriteHref)}</h${heading[1].length}>`;
			index += 1;
			continue;
		}
		if (line.startsWith(">")) {
			const buf = [];
			while (index < lines.length && lines[index].startsWith(">")) {
				buf.push(lines[index].replace(/^>\s?/, ""));
				index += 1;
			}
			html += `<blockquote><p>${renderInline(buf.join(" "), resolveUrl, rewriteHref)}</p></blockquote>`;
			continue;
		}
		if (/^\s*[-*]\s+/.test(line)) {
			const items = [];
			while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
				items.push(`<li>${renderInline(lines[index].replace(/^\s*[-*]\s+/, ""), resolveUrl, rewriteHref)}</li>`);
				index += 1;
			}
			html += `<ul>${items.join("")}</ul>`;
			continue;
		}
		if (/^\s*\d+[.)]\s+/.test(line)) {
			const items = [];
			while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
				items.push(`<li>${renderInline(lines[index].replace(/^\s*\d+[.)]\s+/, ""), resolveUrl, rewriteHref)}</li>`);
				index += 1;
			}
			html += `<ol>${items.join("")}</ol>`;
			continue;
		}
		const buf = [line];
		index += 1;
		while (
			index < lines.length &&
			lines[index].trim() !== "" &&
			!/^(#{1,6}\s|```|>|\s*[-*]\s+|\s*\d+[.)]\s+)/.test(lines[index])
		) {
			buf.push(lines[index]);
			index += 1;
		}
		html += `<p>${renderInline(buf.join(" "), resolveUrl, rewriteHref)}</p>`;
	}
	return html;
}

function renderInline(text, resolveUrl, rewriteHref) {
	const pattern = /(!\[[^\]]*\]\([^)]+\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g;
	let html = "";
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		html += escapeHtml(text.slice(last, match.index));
		const token = match[0];
		if (token.startsWith("![")) {
			const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(token);
			const src = resolveUrl(image[2].trim());
			html += `<img src="${escapeHtml(src)}" alt="${escapeHtml(image[1])}">`;
		} else if (token.startsWith("`")) {
			html += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
		} else if (token.startsWith("**")) {
			html += `<strong>${escapeHtml(token.slice(2, -2))}</strong>`;
		} else if (token.startsWith("*")) {
			html += `<em>${escapeHtml(token.slice(1, -1))}</em>`;
		} else {
			const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
			html += `<a href="${escapeHtml(hrefFor(link[2].trim(), rewriteHref))}">${escapeHtml(link[1])}</a>`;
		}
		last = match.index + token.length;
	}
	html += escapeHtml(text.slice(last));
	return html;
}

export function formatDate(value, locale, timeZone) {
	if (!value) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat(locale || "ja", {
		dateStyle: "long",
		timeZone: timeZone || "Asia/Tokyo",
	}).format(date);
}

export function resolvedImage(value, resolveUrl = (src) => src) {
	const image = imageSource(value);
	if (!image) return null;
	const src = resolveUrl(image.src);
	if (!src) return null;
	return { src, alt: image.alt };
}

export function collectMediaSources(post) {
	const sources = [];
	const push = (src) => {
		if (typeof src === "string" && src && !sources.includes(src)) sources.push(src);
	};
	walk(post.image, push);
	if (typeof post.content === "string") {
		for (const match of post.content.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) push(match[1]);
	}
	walk(post.content, push);
	return sources;
}

function walk(value, push) {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) {
		for (const item of value) walk(item, push);
		return;
	}
	const image = imageSource(value);
	if (image && (value._type === "image" || value.src || value.url || value.$media || value.asset || value.meta)) {
		push(image.src);
	}
	if (Array.isArray(value.images)) walk(value.images, push);
	if (Array.isArray(value.children)) walk(value.children, push);
}

export function pageDocument({
	lang,
	title,
	description,
	canonical,
	image,
	robots,
	base,
	siteTitle,
	body,
	sourceNote,
	kind,
	nav = [],
}) {
	const css = sitePath(base, "/assets/site.css");
	const icon = sitePath(base, "/favicon.svg");
	const home = sitePath(base, "/");
	const links = nav.length ? nav : [{ label: "投稿", href: sitePath(base, "/posts/") }];
	const meta = [
		`<meta charset="utf-8">`,
		`<meta name="viewport" content="width=device-width, initial-scale=1">`,
		`<title>${escapeHtml(title)}</title>`,
		description ? `<meta name="description" content="${escapeHtml(description)}">` : "",
		robots ? `<meta name="robots" content="${escapeHtml(robots)}">` : "",
		canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : "",
		`<meta property="og:title" content="${escapeHtml(title)}">`,
		description ? `<meta property="og:description" content="${escapeHtml(description)}">` : "",
		`<meta property="og:type" content="${kind === "post" ? "article" : "website"}">`,
		canonical ? `<meta property="og:url" content="${escapeHtml(canonical)}">` : "",
		image ? `<meta property="og:image" content="${escapeHtml(image)}">` : "",
		`<link rel="icon" href="${escapeHtml(icon)}" type="image/svg+xml">`,
		`<link rel="stylesheet" href="${escapeHtml(css)}">`,
	]
		.filter(Boolean)
		.join("\n    ");

	return `<!DOCTYPE html>
<html lang="${escapeHtml(lang || "ja")}">
  <head>
    ${meta}
  </head>
  <body>
    <a class="skip" href="#main">本文へスキップ</a>
    <header class="mast">
      <div class="wrap mast__inner">
        <a class="brand" href="${escapeHtml(home)}">${escapeHtml(siteTitle)}</a>
        <nav class="mast__nav" aria-label="サイト">
          ${links.map((link) => `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`).join("\n          ")}
        </nav>
      </div>
    </header>
    <main id="main">${body}</main>
    <footer class="colophon">
      <div class="wrap">
        <p>${escapeHtml(siteTitle)}</p>
        ${sourceNote ? `<p class="note">${escapeHtml(sourceNote)}</p>` : ""}
      </div>
    </footer>
  </body>
</html>
`;
}
