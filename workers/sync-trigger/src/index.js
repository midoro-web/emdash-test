// Starts the sync check on GitHub on a Cloudflare Cron Trigger.
//
// GitHub delays or skips scheduled workflow runs when it is busy, so the
// sync check's own schedule can be hours apart. Cloudflare's Cron Triggers run
// on time, so this Worker starts sync-check.yml with workflow_dispatch every
// 30 minutes. It has no HTTP endpoint and stores nothing.

export const API_VERSION = "2022-11-28";

export default {
	scheduled: (_controller, env, ctx) => ctx.waitUntil(startSyncCheck(env)),
};

export function configProblems(env) {
	const problems = [];
	if (!env.GITHUB_TOKEN) problems.push("GITHUB_TOKEN is missing");
	if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPO || "")) problems.push("GITHUB_REPO must be owner/name");
	if (!env.WORKFLOW) problems.push("WORKFLOW is missing");
	if (!env.REF) problems.push("REF is missing");
	return problems;
}

/** Ask GitHub to run the sync check. Throws so the cron run is marked failed. */
export async function startSyncCheck(env, fetchImpl = fetch) {
	const problems = configProblems(env);
	if (problems.length) throw new Error(`Sync trigger is not configured: ${problems.join("; ")}.`);

	const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${encodeURIComponent(env.WORKFLOW)}/dispatches`;
	const response = await fetchImpl(url, {
		method: "POST",
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${env.GITHUB_TOKEN}`,
			"Content-Type": "application/json",
			"User-Agent": "emdash-test-sync-trigger",
			"X-GitHub-Api-Version": API_VERSION,
		},
		body: JSON.stringify({ ref: env.REF }),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300);
		throw new Error(`GitHub refused to start ${env.WORKFLOW}: ${response.status} ${detail}`);
	}
	console.log(`Started ${env.WORKFLOW} on ${env.GITHUB_REPO}@${env.REF} (${response.status}).`);
	return response.status;
}
