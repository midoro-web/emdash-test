// Keep the Xserver site in step with what EmDash has published.
//
//   node static-export/sync.mjs snapshot   before the Astro build: record the
//                                          published posts and pages and the
//                                          revision of each that the build is
//                                          about to render
//   node static-export/sync.mjs check      compare the deployed build-info.json
//                                          with what is published now
//
// The snapshot is taken before the build, so anything published while the
// build runs shows up as a difference on the next check rather than being
// missed. static-export/xserver.mjs publishes the snapshot as
// <base>/build-info.json.
//
// check exits 0 when the site is current, 2 when it is stale (an entry was
// published, changed, or unpublished since the last deploy, or a deploy
// failed), and 1 when it could not tell.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describeHeaders, diagnosticsInterceptor, parseHeaders } from "./http.mjs";

export const SNAPSHOT_PATH = path.resolve(".cache", "xserver-build-info.json");
const COLLECTIONS = ["posts", "pages"];

function text(env, name, fallback = "") {
	const value = env[name];
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

async function client(env) {
	const baseUrl = text(env, "EMDASH_URL").replace(/\/$/, "");
	const token = text(env, "EMDASH_TOKEN");
	if (!baseUrl || !token) return null;
	const { EmDashClient } = await import("emdash/client");
	const { customHeadersInterceptor } = await import("emdash/client/cf-access");
	const headers = parseHeaders(env.EMDASH_HEADERS, () => {});
	return new EmDashClient({
		baseUrl,
		token,
		interceptors: [customHeadersInterceptor(headers), diagnosticsInterceptor()],
	});
}

/** Every published entry with the revision that is live now. */
export async function fetchPublished(api) {
	const entries = [];
	for (const collection of COLLECTIONS) {
		let cursor;
		const seen = new Set();
		do {
			let page;
			try {
				page = await api.list(collection, { status: "published", limit: 100, cursor });
			} catch (error) {
				// A site without a pages collection is fine.
				if (error?.status === 404) break;
				throw error;
			}
			for (const item of page.items || []) {
				if (item.status && item.status !== "published") continue;
				entries.push({
					collection,
					id: item.id,
					slug: item.slug ?? "",
					revision: item.liveRevisionId || item.updatedAt || "",
				});
			}
			cursor = page.nextCursor || undefined;
			if (cursor && seen.has(cursor)) throw new Error("EmDash returned a repeated pagination cursor.");
			if (cursor) seen.add(cursor);
		} while (cursor);
	}
	return entries.sort((a, b) => `${a.collection}/${a.id}`.localeCompare(`${b.collection}/${b.id}`));
}

/** What differs between the deployed build and what is published now. */
export function compare(deployed, current) {
	const key = (entry) => `${entry.collection}/${entry.id}`;
	const before = new Map(deployed.map((entry) => [key(entry), entry]));
	const now = new Map(current.map((entry) => [key(entry), entry]));
	const added = current.filter((entry) => !before.has(key(entry)));
	const changed = current.filter((entry) => before.has(key(entry)) && before.get(key(entry)).revision !== entry.revision);
	const removed = deployed.filter((entry) => !now.has(key(entry)));
	return { added, changed, removed, stale: added.length + changed.length + removed.length > 0 };
}

async function snapshot(env) {
	const api = await client(env);
	if (!api) {
		console.warn("EMDASH_URL or EMDASH_TOKEN is unset: no build-info.json, so the sync check cannot run.");
		return;
	}
	console.log(describeHeaders(parseHeaders(env.EMDASH_HEADERS, () => {})));
	const entries = await fetchPublished(api);
	await mkdir(path.dirname(SNAPSHOT_PATH), { recursive: true });
	await writeFile(SNAPSHOT_PATH, `${JSON.stringify({ builtAt: new Date().toISOString(), entries }, null, "\t")}\n`);
	console.log(`Recorded ${entries.length} published entries for build-info.json.`);
}

async function check(env, fetchImpl = fetch) {
	const siteUrl = text(env, "SITE_URL").replace(/\/$/, "");
	if (!siteUrl) throw new Error("SITE_URL is required.");
	const api = await client(env);
	if (!api) throw new Error("EMDASH_URL and EMDASH_TOKEN are required.");

	const response = await fetchImpl(`${siteUrl}/build-info.json`, { headers: { "Cache-Control": "no-cache" } });
	if (response.status === 404) {
		console.log("The site has no build-info.json yet (deployed before the sync check existed).");
		return 2;
	}
	if (!response.ok) throw new Error(`${siteUrl}/build-info.json returned HTTP ${response.status}.`);
	const deployed = await response.json();
	const current = await fetchPublished(api);
	const result = compare(deployed.entries || [], current);

	console.log(`Deployed build: ${deployed.builtAt} (${(deployed.entries || []).length} entries). Published now: ${current.length}.`);
	const show = (label, list) => list.forEach((entry) => console.log(`  ${label} ${entry.collection}/${entry.slug || entry.id}`));
	show("published since:", result.added);
	show("changed since:  ", result.changed);
	show("unpublished:    ", result.removed);
	console.log(result.stale ? "The site is out of date." : "The site is up to date.");
	return result.stale ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const command = process.argv[2];
	const run = command === "snapshot" ? snapshot : command === "check" ? check : null;
	if (!run) {
		console.error("Usage: node static-export/sync.mjs snapshot|check");
		process.exit(1);
	}
	run(process.env)
		.then((code) => process.exit(typeof code === "number" ? code : 0))
		.catch((error) => {
			console.error(error instanceof Error ? error.message : error);
			process.exit(1);
		});
}

