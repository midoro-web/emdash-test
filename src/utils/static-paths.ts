import { getEmDashCollection, getTaxonomyTermsWithCacheHint } from "emdash";

// Helpers for the Xserver build (astro.static.config.mjs), which prerenders
// every page. The Worker build renders on demand and ignores getStaticPaths().

/** True in the Xserver build, where every page is static HTML. */
export const staticExport = import.meta.env.STATIC_EXPORT === true;

/** Every published entry in a collection, newest first, following cursors. */
export async function allEntries(collection: string, where?: Record<string, string>) {
	const entries = [];
	let cursor: string | undefined;
	do {
		const page = await getEmDashCollection(collection, {
			where,
			orderBy: { published_at: "desc" },
			limit: 100,
			cursor,
		});
		if (page.error) throw page.error;
		entries.push(...page.entries);
		cursor = page.nextCursor;
	} while (cursor);
	return entries;
}

/**
 * One page of a post list, 20 at a time with cursors. The Xserver build
 * cannot serve ?cursor= pages, so it lists every entry on one page.
 */
export async function listPage(
	collection: string,
	{ where, cursor }: { where?: Record<string, string>; cursor?: string } = {},
) {
	const page = await getEmDashCollection(collection, {
		where,
		orderBy: { published_at: "desc" },
		limit: 20,
		cursor,
	});
	if (!staticExport) return page;
	return { ...page, entries: await allEntries(collection, where), nextCursor: undefined };
}

/** Every published entry's slug in a collection. */
export async function entryPaths(collection: string) {
	const entries = await allEntries(collection);
	return entries.map((entry) => ({ params: { slug: entry.id } }));
}

/** Every term slug in a taxonomy. */
export async function termPaths(taxonomy: string) {
	const { data } = await getTaxonomyTermsWithCacheHint(taxonomy, { includeCounts: false });
	return data.map((term) => ({ params: { slug: term.slug } }));
}

/**
 * The year and month of a post, as the Archives widget groups them
 * (`/archives/2026` and `/archives/2026/12`).
 */
export function archiveKey(publishedAt: unknown) {
	const date = publishedAt instanceof Date ? publishedAt : publishedAt ? new Date(String(publishedAt)) : null;
	if (!date || Number.isNaN(date.getTime())) return null;
	return { year: `${date.getFullYear()}`, month: `${date.getMonth() + 1}`.padStart(2, "0") };
}

/** Every year and month that has a published post. */
export async function archivePaths() {
	const periods = new Set<string>();
	for (const post of await allEntries("posts")) {
		const key = archiveKey(post.data.publishedAt);
		if (!key) continue;
		periods.add(key.year);
		periods.add(`${key.year}/${key.month}`);
	}
	return [...periods].map((period) => ({ params: { period } }));
}
