import { getEmDashCollection, getTaxonomyTermsWithCacheHint } from "emdash";

// getStaticPaths() helpers for the Xserver build (astro.static.config.mjs).
// The Worker build renders on demand and ignores getStaticPaths().

/** Every published entry's slug in a collection, following cursors. */
export async function entryPaths(collection: string) {
	const paths: { params: { slug: string } }[] = [];
	let cursor: string | undefined;
	do {
		const page = await getEmDashCollection(collection, {
			orderBy: { published_at: "desc" },
			limit: 100,
			cursor,
		});
		if (page.error) throw page.error;
		for (const entry of page.entries) paths.push({ params: { slug: entry.id } });
		cursor = page.nextCursor;
	} while (cursor);
	return paths;
}

/** Every term slug in a taxonomy. */
export async function termPaths(taxonomy: string) {
	const { data } = await getTaxonomyTermsWithCacheHint(taxonomy, { includeCounts: false });
	return data.map((term) => ({ params: { slug: term.slug } }));
}
