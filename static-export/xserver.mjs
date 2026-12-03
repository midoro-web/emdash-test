// Finish the Astro static build (astro.static.config.mjs) for Xserver.
//
// The theme writes root-relative links ("/posts", menu URLs from the CMS)
// and absolute URLs on the site origin (RSS, Open Graph). This rewrites
// them under SITE_BASE, downloads media from the Worker (behind Cloudflare
// Access) into media/, drops the admin bundles no public page loads, and
// writes the Apache files. The result is dist-xserver/client/<base>.
//
//   npm run build:xserver
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import * as pagefind from "pagefind";

import { describeResponse, parseHeaders } from "./http.mjs";
import { SNAPSHOT_PATH } from "./sync.mjs";

const TEXT_FILES = /\.(html|xml)$/;
const MEDIA_PREFIX = "/_emdash/api/media/file/";
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

/** "/emdash-test" from "emdash-test/", and "" for the domain root. */
function normalizeBase(base) {
	const value = String(base || "").trim();
	if (!value || value === "/") return "";
	return `/${value.replace(/^\/+|\/+$/g, "")}`;
}

function text(env, name, fallback = "") {
	const value = env[name];
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

async function walk(dir) {
	const files = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) files.push(...(await walk(full)));
		else files.push(full);
	}
	return files;
}

/**
 * Map one URL found in a page. Root-relative paths and absolute URLs on
 * the site origin move under the base. Media paths point at the local
 * copy, other EmDash paths (the admin) at the Worker. Anything already
 * under the base, protocol-relative, or on another origin is unchanged.
 */
export function createUrlMapper({ base, siteOrigin, emdashUrl, media }) {
	const mapPath = (pathname) => {
		if (pathname === base || pathname.startsWith(`${base}/`)) return pathname;
		if (pathname.startsWith(MEDIA_PREFIX)) {
			const key = decodeURIComponent(pathname.slice(MEDIA_PREFIX.length).split(/[?#]/)[0]);
			if (/^[\w.-]+$/.test(key) && !key.startsWith(".")) {
				media.add(key);
				return `${base}/media/${key}`;
			}
		}
		if (pathname.startsWith("/_emdash/")) return emdashUrl ? `${emdashUrl}${pathname}` : pathname;
		return `${base}${pathname}`;
	};
	const map = (value) => {
		if (value.startsWith("/") && !value.startsWith("//")) return mapPath(value);
		if (siteOrigin && value.startsWith(`${siteOrigin}/`)) {
			const mapped = mapPath(value.slice(siteOrigin.length));
			return mapped.startsWith("http") ? mapped : `${siteOrigin}${mapped}`;
		}
		return value;
	};
	return (value) => {
		// Astro's /_image endpoint needs a server, so point at the original file.
		const endpoint = value.match(/^[^?#]*\/_image\?([^#]*)/);
		if (endpoint) {
			const href = new URLSearchParams(endpoint[1].replaceAll("&amp;", "&")).get("href");
			if (href && siteOrigin && href.startsWith(`${siteOrigin}/`)) return mapPath(href.slice(siteOrigin.length));
			if (href) return map(href);
		}
		return map(value);
	};
}

export function rewriteDocument(source, mapUrl, siteOrigin) {
	let out = source.replace(
		/(\s(?:href|src|action|poster|data-endpoint|content))="([^"]*)"/g,
		(_, attr, value) => `${attr}="${mapUrl(value)}"`,
	);
	out = out.replace(/(\ssrcset)="([^"]*)"/g, (_, attr, value) => {
		const parts = value.split(",").map((part) => {
			const [url, ...rest] = part.trim().split(/\s+/);
			return [mapUrl(url), ...rest].join(" ");
		});
		return `${attr}="${parts.join(", ")}"`;
	});
	if (siteOrigin) {
		// RSS links, JSON-LD, and other absolute URLs outside attributes.
		const escaped = siteOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		out = out.replace(new RegExp(`${escaped}/[^\\s"'<>)]*`, "g"), (url) => mapUrl(url));
	}
	return out;
}

async function downloadMedia(keys, mediaDir, { emdashUrl, token, headers }) {
	if (!keys.size) return;
	if (!emdashUrl) {
		const message = `${keys.size} media file(s) are referenced but EMDASH_URL is unset.`;
		// In CI, refuse to publish a site with missing images.
		if (process.env.CI) throw new Error(message);
		console.warn(`${message} They will be missing.`);
		return;
	}
	await mkdir(mediaDir, { recursive: true });
	for (const key of keys) {
		const request = new Request(`${emdashUrl}${MEDIA_PREFIX}${encodeURIComponent(key)}`, {
			headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		});
		const response = await fetch(request);
		if (!response.ok) {
			console.warn(await describeResponse(request, response));
			throw new Error(`Media ${key} returned HTTP ${response.status}.`);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		if (bytes.length > MAX_MEDIA_BYTES) throw new Error(`Media ${key} is larger than ${MAX_MEDIA_BYTES} bytes.`);
		await writeFile(path.join(mediaDir, key), bytes);
	}
	console.log(`Downloaded ${keys.size} media file(s).`);
}

/** Keep only the _astro files that pages, or files they load, reference. */
async function pruneAssets(siteDir) {
	const astroDir = path.join(siteDir, "_astro");
	const all = (await walk(astroDir)).map((file) => path.relative(astroDir, file).replaceAll("\\", "/"));
	const known = new Set(all);
	const keep = new Set();
	const queue = [];
	const scan = (source, fromDir) => {
		for (const match of source.matchAll(/(?:_astro\/|\.\/|\.\.\/)([\w./-]+\.\w{2,5})/g)) {
			const raw = match[0];
			let rel;
			if (raw.startsWith("_astro/")) rel = match[1];
			else rel = path.posix.normalize(path.posix.join(fromDir, raw));
			if (known.has(rel) && !keep.has(rel)) {
				keep.add(rel);
				queue.push(rel);
			}
		}
	};
	for (const file of await walk(siteDir)) {
		if (TEXT_FILES.test(file)) scan(await readFile(file, "utf8"), "");
	}
	while (queue.length) {
		const rel = queue.pop();
		if (/\.(js|css|mjs)$/.test(rel)) scan(await readFile(path.join(astroDir, rel), "utf8"), path.posix.dirname(rel));
	}
	let removed = 0;
	let bytes = 0;
	for (const rel of all) {
		if (keep.has(rel)) continue;
		const full = path.join(astroDir, rel);
		bytes += (await stat(full)).size;
		await rm(full);
		removed += 1;
	}
	console.log(`Kept ${keep.size} asset(s); removed ${removed} unused (${(bytes / 1024 / 1024).toFixed(1)} MB).`);
}

/**
 * Write the Pagefind index the search page loads from <base>/pagefind/.
 * Only post and page bodies are marked with data-pagefind-body.
 */
async function buildSearchIndex(siteDir) {
	const { index, errors } = await pagefind.createIndex();
	if (!index) throw new Error(`Pagefind did not start: ${errors.join("; ")}`);
	try {
		const added = await index.addDirectory({ path: siteDir });
		if (added.errors.length) throw new Error(`Pagefind could not index the site: ${added.errors.join("; ")}`);
		const written = await index.writeFiles({ outputPath: path.join(siteDir, "pagefind") });
		if (written.errors.length) throw new Error(`Pagefind could not write the index: ${written.errors.join("; ")}`);
		console.log(`Indexed ${added.page_count} page(s) for search.`);
	} finally {
		await pagefind.close();
	}
}

/**
 * Publish the snapshot sync.mjs took before the build as build-info.json,
 * for the sync check to compare against. The snapshot is consumed so a later
 * build cannot ship a stale one.
 */
async function publishBuildInfo(siteDir) {
	let snapshot;
	try {
		snapshot = await readFile(SNAPSHOT_PATH, "utf8");
	} catch {
		const message = "No build snapshot (run node static-export/sync.mjs snapshot before the build).";
		if (process.env.CI) throw new Error(message);
		console.warn(`${message} build-info.json is not written.`);
		return;
	}
	await writeFile(path.join(siteDir, "build-info.json"), snapshot);
	await rm(SNAPSHOT_PATH);
}

/** Add a robots noindex tag unless the page already has a robots tag. */
export function addNoIndex(html) {
	if (/<meta\s+name="robots"/i.test(html)) return html;
	return html.replace(/<head(\s[^>]*)?>/i, (head) => `${head}<meta name="robots" content="noindex, nofollow">`);
}

/** X-Robots-Tag also covers rss.xml and media, which have no meta tag. */
function renderHtaccess(base, noIndex) {
	const robots = noIndex
		? `<IfModule mod_headers.c>\nHeader set X-Robots-Tag "noindex, nofollow"\n</IfModule>\n`
		: "";
	return `AddDefaultCharset UTF-8\nDirectoryIndex index.html\nOptions -Indexes\nErrorDocument 404 ${base}/404.html\n${robots}`;
}

export async function finishXserver(env = process.env) {
	// Same rule as astro.static.config.mjs: unset means /emdash-test.
	const base = normalizeBase(env.SITE_BASE ?? "/emdash-test");
	const siteUrl = text(env, "SITE_URL", "https://test-cyujo.com/emdash-test");
	const siteOrigin = new URL(siteUrl).origin;
	const emdashUrl = text(env, "EMDASH_URL").replace(/\/$/, "");
	const clientDir = path.resolve(text(env, "XSERVER_BUILD_DIR", "dist-xserver/client"));
	const siteDir = base ? path.join(clientDir, ...base.split("/").filter(Boolean)) : clientDir;

	// Search engines are kept out until SITE_ALLOW_INDEXING=1 is set at
	// launch, whatever the CMS staging setting says.
	const noIndex = !(env.SITE_ALLOW_INDEXING === "1" || env.SITE_ALLOW_INDEXING === "true");

	const media = new Set();
	const mapUrl = createUrlMapper({ base, siteOrigin, emdashUrl, media });
	const files = (await walk(siteDir)).filter((file) => TEXT_FILES.test(file));
	for (const file of files) {
		const source = await readFile(file, "utf8");
		let out = rewriteDocument(source, mapUrl, siteOrigin);
		if (noIndex && file.endsWith(".html")) out = addNoIndex(out);
		if (out !== source) await writeFile(file, out);
	}
	await buildSearchIndex(siteDir);
	await downloadMedia(media, path.join(siteDir, "media"), {
		emdashUrl,
		token: text(env, "EMDASH_TOKEN"),
		headers: parseHeaders(env.EMDASH_HEADERS, () => {}),
	});
	await pruneAssets(siteDir);
	await writeFile(path.join(siteDir, ".htaccess"), renderHtaccess(base, noIndex));
	await publishBuildInfo(siteDir);
	console.log(`Rewrote ${files.length} page(s) under ${base || "/"} in ${siteDir}.`);
	return { siteDir, pages: files.length, media: media.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	finishXserver().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
