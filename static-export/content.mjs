import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { plainText, safeSlug } from "./html.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const samplePostsPath = path.join(here, "sample", "posts.json");
export const sampleDir = path.join(here, "sample");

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

function asArray(value) {
	if (Array.isArray(value)) return value;
	if (value && Array.isArray(value.items)) return value.items;
	if (value && Array.isArray(value.posts)) return value.posts;
	throw new Error("Content file must be an array, or an object with items or posts.");
}

function authorNames(item) {
	const credits = [];
	const lists = [item?.bylines, item?.data?.bylines];
	for (const list of lists) {
		if (!Array.isArray(list)) continue;
		for (const credit of list) {
			if (typeof credit === "string") credits.push(credit);
			const byline = credit?.byline ?? credit;
			const name = byline?.displayName || byline?.display_name || byline?.name;
			if (typeof name === "string" && name.trim()) credits.push(name.trim());
		}
	}
	return [...new Set(credits)];
}

function field(data, ...keys) {
	for (const key of keys) {
		const value = data?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

export function normalizeItem(item) {
	const data = item?.data && typeof item.data === "object" ? item.data : {};
	const title = field(data, "title", "name") || field(item, "title") || "無題";
	const slug = safeSlug(item?.slug || data.slug || "");
	const imageValue = data.featured_image || data.featuredImage || data.image || null;
	return {
		id: typeof item?.id === "string" ? item.id : slug || title,
		slug,
		title,
		excerpt: field(data, "excerpt", "summary", "description"),
		content: data.content ?? data.body ?? "",
		publishedAt: item?.publishedAt || data.publishedAt || item?.createdAt || null,
		updatedAt: item?.updatedAt || item?.publishedAt || null,
		authors: authorNames(item),
		image: imageValue,
		seoTitle: typeof item?.seo?.title === "string" ? item.seo.title : "",
		seoDescription: typeof item?.seo?.description === "string" ? item.seo.description : "",
		noIndex: item?.seo?.noIndex === true,
		status: item?.status || "published",
	};
}

export function preparePosts(items) {
	const used = new Set();
	const posts = [];
	for (const item of items) {
		if (item?.status && item.status !== "published") continue;
		const post = normalizeItem(item);
		if (!post.slug) {
			console.warn(`Skipping entry without a safe slug: ${post.id || post.title}`);
			continue;
		}
		let slug = post.slug;
		if (used.has(slug)) slug = safeSlug(`${slug}-${post.id}`) || `${slug}-${used.size}`;
		used.add(slug);
		posts.push({ ...post, slug });
	}
	posts.sort((a, b) => {
		const left = Date.parse(a.publishedAt || "") || 0;
		const right = Date.parse(b.publishedAt || "") || 0;
		return right - left || a.title.localeCompare(b.title, "ja");
	});
	return posts;
}

async function readJson(file) {
	return JSON.parse(await readFile(file, "utf8"));
}

function requireApi(env) {
	return env.EMDASH_REQUIRE_API === "1" || env.EMDASH_REQUIRE_API === "true";
}

/**
 * Published posts come from the live EmDash REST API when EMDASH_URL is set.
 * The official client paginates with cursors and sends the bearer token.
 * With no URL, the bundled sample is used so a local build still succeeds.
 * EMDASH_REQUIRE_API=1 refuses the sample. That is what CI sets, so an empty
 * secret cannot replace the live site with the sample.
 */
export async function loadContent(env) {
	if (env.EMDASH_CONTENT_FILE) {
		const items = asArray(await readJson(env.EMDASH_CONTENT_FILE));
		return { source: "file", items, site: {} };
	}

	const baseUrl = typeof env.EMDASH_URL === "string" ? env.EMDASH_URL.trim().replace(/\/$/, "") : "";
	if (!baseUrl) {
		if (requireApi(env)) {
			throw new Error("EMDASH_URL is required when EMDASH_REQUIRE_API=1. Refusing to publish the sample.");
		}
		console.log("EMDASH_URL is unset. Building the bundled sample posts.");
		return { source: "sample", items: asArray(await readJson(samplePostsPath)), site: {} };
	}

	const token = typeof env.EMDASH_TOKEN === "string" ? env.EMDASH_TOKEN.trim() : "";
	const localhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl);
	if (requireApi(env) && !token && !localhost) {
		throw new Error("EMDASH_TOKEN is required when EMDASH_REQUIRE_API=1.");
	}

	try {
		return await loadFromApi(env, baseUrl, token, localhost);
	} catch (error) {
		if (env.EMDASH_SAMPLE_FALLBACK === "1" && !requireApi(env)) {
			console.warn(`EmDash API failed (${error instanceof Error ? error.message : error}). Using the sample.`);
			return { source: "sample", items: asArray(await readJson(samplePostsPath)), site: {} };
		}
		throw error;
	}
}

async function loadFromApi(env, baseUrl, token, localhost) {
	const { EmDashClient } = await import("emdash/client");
	const { customHeadersInterceptor } = await import("emdash/client/cf-access");
	const client = new EmDashClient({
		baseUrl,
		token: token || undefined,
		devBypass: localhost && !token,
		interceptors: [customHeadersInterceptor(headerRecord(env.EMDASH_HEADERS))],
	});
	const collection = (env.EMDASH_COLLECTION || "posts").trim() || "posts";
	const items = await listPublished(client, collection);
	const site = await readSite(client);
	console.log(`Fetched ${items.length} published ${collection} from ${baseUrl}.`);
	return { source: "api", items, site };
}

async function listPublished(client, collection) {
	try {
		return await collect(client, collection, {
			status: "published",
			limit: 100,
			orderBy: "publishedAt",
			order: "desc",
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (!/order|validation/i.test(message)) throw error;
		console.warn("EmDash rejected orderBy=publishedAt. Sorting locally instead.");
		return collect(client, collection, { status: "published", limit: 100 });
	}
}

async function collect(client, collection, options) {
	const items = [];
	const seenCursors = new Set();
	let cursor;
	do {
		if (cursor) {
			if (seenCursors.has(cursor)) throw new Error("EmDash returned a repeated pagination cursor.");
			seenCursors.add(cursor);
		}
		const page = await client.list(collection, { ...options, cursor });
		for (const item of page.items || []) {
			if (!item?.status || item.status === "published") items.push(item);
		}
		cursor = page.nextCursor || undefined;
	} while (cursor && items.length < 10000);
	return items;
}

async function readSite(client) {
	try {
		const settings = await client.request("GET", "/settings");
		if (!settings || typeof settings !== "object") return {};
		return {
			title: typeof settings.title === "string" ? settings.title : "",
			tagline: typeof settings.tagline === "string" ? settings.tagline : "",
			url: typeof settings.url === "string" ? settings.url : "",
			timezone: typeof settings.timezone === "string" ? settings.timezone : "",
		};
	} catch (error) {
		console.warn(
			`Site settings were not read (${error instanceof Error ? error.message : error}). Set SITE_TITLE if you want a title other than the default.`,
		);
		return {};
	}
}

export function excerptOf(post) {
	if (post.excerpt) return post.excerpt;
	const text = plainText(post.content).replace(/\s+/g, " ").trim();
	if (text.length <= 140) return text;
	return `${text.slice(0, 139)}…`;
}
