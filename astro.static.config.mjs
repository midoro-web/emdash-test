// Static build for Xserver. It renders the same Astro theme as the Worker,
// but every page under src/pages is prerendered at build time from the live
// EmDash database, under SITE_BASE (default /emdash-test). Only
// dist-xserver/client is published; the server bundle is discarded.
//
//   npm run build:xserver
import cloudflare from "@astrojs/cloudflare";
import { defineConfig } from "astro/config";

import base from "./astro.config.mjs";

// SITE_BASE="" or "/" publishes at the domain root; unset means /emdash-test.
const siteBase = (process.env.SITE_BASE ?? "/emdash-test").replace(/^\/+|\/+$/g, "");
const siteUrl = process.env.SITE_URL || "https://test-cyujo.com/emdash-test";

/** Prerender the theme's own pages; EmDash's injected admin and API routes stay on demand. */
const prerenderSitePages = {
	name: "prerender-site-pages",
	hooks: {
		"astro:route:setup": ({ route }) => {
			if (route.component.replaceAll("\\", "/").startsWith("src/pages/")) route.prerender = true;
		},
	},
};

export default defineConfig({
	...base,
	site: new URL(siteUrl).origin,
	base: siteBase ? `/${siteBase}` : "/",
	trailingSlash: "ignore",
	build: { format: "directory" },
	outDir: "dist-xserver",
	vite: {
		...base.vite,
		// Read by the theme to leave out comments and live search.
		define: { "import.meta.env.STATIC_EXPORT": "true" },
	},
	// Media lives behind Cloudflare Access, so the build cannot fetch it to
	// optimize. Images keep their original URLs and static-export/xserver.mjs
	// downloads them.
	adapter: cloudflare({ configPath: "wrangler.static.jsonc", imageService: "passthrough" }),
	integrations: [...base.integrations, prerenderSitePages],
});
