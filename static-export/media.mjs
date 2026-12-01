import { existsSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { collectMediaSources, sitePath } from "./html.mjs";
import { describeResponse } from "./http.mjs";

const MAX_BYTES = 25 * 1024 * 1024;

const EXTENSIONS = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/svg+xml": "svg",
	"image/bmp": "bmp",
	"image/x-icon": "ico",
};

function extensionFrom(src, contentType) {
	const type = (contentType || "").split(";")[0].trim().toLowerCase();
	if (EXTENSIONS[type]) return EXTENSIONS[type];
	try {
		const pathname = src.startsWith("/") || /^https?:/i.test(src) ? new URL(src, "https://example.test").pathname : src;
		const ext = path.extname(pathname).replace(".", "").toLowerCase();
		if (/^[a-z0-9]{1,5}$/.test(ext)) return ext === "jpeg" ? "jpg" : ext;
	} catch {
		return "bin";
	}
	return "bin";
}

function inside(root, candidate) {
	const resolvedRoot = path.resolve(root);
	const resolved = path.resolve(candidate);
	return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
}

/**
 * Copy or download every image the pages reference into assets/media.
 * The bearer token is sent only to the EmDash origin. A failed download
 * leaves the absolute CMS URL in place so one missing file does not
 * discard the rest of the site.
 */
export async function localizeMedia(posts, options) {
	const sources = new Set();
	for (const post of posts) {
		for (const src of collectMediaSources(post)) sources.add(src);
	}
	const mediaDir = path.join(options.outDir, "assets", "media");
	await mkdir(mediaDir, { recursive: true });
	const map = new Map();
	for (const src of sources) {
		const local = await materialize(src, mediaDir, options);
		if (local) map.set(src, sitePath(options.base, `/assets/media/${local}`));
	}
	return (src) => {
		if (!src) return "";
		if (map.has(src)) return map.get(src);
		if (src.startsWith("/") && options.emdashUrl) return new URL(src, `${options.emdashUrl}/`).href;
		return src;
	};
}

async function materialize(src, mediaDir, options) {
	const localFile = localSample(src, options.sampleDir);
	if (localFile) {
		const filename = `${hash(src)}.${extensionFrom(localFile)}`;
		await copyFile(localFile, path.join(mediaDir, filename));
		return filename;
	}
	const remote = remoteUrl(src, options.emdashUrl);
	if (!remote) return null;
	try {
		const headers = {};
		if (options.emdashUrl && new URL(remote).origin === new URL(options.emdashUrl).origin) {
			if (options.token) headers.Authorization = `Bearer ${options.token}`;
			Object.assign(headers, options.headers || {});
		}
		const request = new Request(remote, { headers, redirect: "follow" });
		const response = await fetch(request);
		if (!response.ok) {
			console.warn(`Media ${remote} returned HTTP ${response.status}. Leaving the remote URL.`);
			if (response.status === 401 || response.status === 403) console.warn(await describeResponse(request, response));
			return null;
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		if (bytes.length > MAX_BYTES) {
			console.warn(`Media ${remote} is larger than ${MAX_BYTES} bytes. Leaving the remote URL.`);
			return null;
		}
		const filename = `${hash(remote)}.${extensionFrom(remote, response.headers.get("content-type"))}`;
		await writeFile(path.join(mediaDir, filename), bytes);
		return filename;
	} catch (error) {
		console.warn(`Could not download ${remote}: ${error instanceof Error ? error.message : error}`);
		return null;
	}
}

function localSample(src, sampleDir) {
	if (!sampleDir || /^https?:/i.test(src) || src.startsWith("/")) return null;
	const candidate = path.resolve(sampleDir, src);
	if (!inside(sampleDir, candidate) || !existsSync(candidate)) return null;
	return candidate;
}

function remoteUrl(src, emdashUrl) {
	if (/^https?:\/\//i.test(src)) return src;
	if (src.startsWith("/") && emdashUrl) return new URL(src, `${emdashUrl}/`).href;
	return "";
}

function hash(value) {
	return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
