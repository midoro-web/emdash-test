import { definePlugin } from "emdash";

const DEFAULT_WORKFLOW = "publish-xserver.yml";
const DEFAULT_EVENT = "emdash-publish";
const DEFAULT_REF = "main";
const DEFAULT_COLLECTIONS = "posts";
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Descriptor registered from astro.config.mjs.
 * Credentials are not stored here. The admin settings form, or Worker
 * secrets, supply them at runtime.
 */
export function githubDispatchPlugin() {
	return {
		id: "github-dispatch",
		displayName: "GitHub dispatch",
		description: "公開・非公開のあと、Xserver 向け静的サイトの GitHub Actions を起動します。",
		version: "1.0.0",
		format: "native",
		entrypoint: "@emdash-test/github-dispatch",
		capabilities: ["content:read", "network:request"],
		allowedHosts: ["api.github.com"],
	};
}

export function createPlugin() {
	return definePlugin({
		id: "github-dispatch",
		displayName: "GitHub dispatch",
		description: "公開・非公開のあと、Xserver 向け静的サイトの GitHub Actions を起動します。",
		version: "1.0.0",
		capabilities: ["content:read", "network:request"],
		allowedHosts: ["api.github.com"],
		admin: {
			settingsSchema: {
				enabled: {
					type: "boolean",
					label: "公開時に GitHub Actions を起動する",
					default: true,
				},
				repository: {
					type: "string",
					label: "GitHub リポジトリ",
					description: "owner/name。空なら環境変数 GITHUB_DISPATCH_REPOSITORY。",
				},
				token: {
					type: "secret",
					label: "GitHub トークン",
					description:
						"fine-grained PAT（Actions: Read and write）。空なら環境変数 GITHUB_DISPATCH_TOKEN。",
				},
				mode: {
					type: "select",
					label: "起動方法",
					options: [
						{ value: "workflow_dispatch", label: "workflow_dispatch（推奨）" },
						{ value: "repository_dispatch", label: "repository_dispatch" },
					],
					default: "workflow_dispatch",
				},
				workflow: {
					type: "string",
					label: "Workflow ファイル名",
					description: "workflow_dispatch のときだけ使います。",
					default: DEFAULT_WORKFLOW,
				},
				ref: {
					type: "string",
					label: "起動するブランチ",
					default: DEFAULT_REF,
				},
				eventType: {
					type: "string",
					label: "repository_dispatch の event_type",
					default: DEFAULT_EVENT,
				},
				collections: {
					type: "string",
					label: "対象コレクション",
					description: "カンマ区切り。空なら posts。",
					default: DEFAULT_COLLECTIONS,
				},
			},
		},
		hooks: {
			"content:afterPublish": (event, ctx) => dispatchFromHook(event, ctx, "publish"),
			"content:afterUnpublish": (event, ctx) => dispatchFromHook(event, ctx, "unpublish"),
		},
	});
}

export default createPlugin;

async function dispatchFromHook(event, ctx, action) {
	try {
		const values = {
			enabled: await ctx.settings.get("enabled"),
			repository: await ctx.settings.get("repository"),
			token: await ctx.settings.get("token"),
			mode: await ctx.settings.get("mode"),
			workflow: await ctx.settings.get("workflow"),
			ref: await ctx.settings.get("ref"),
			eventType: await ctx.settings.get("eventType"),
			collections: await ctx.settings.get("collections"),
		};
		const settings = resolveDispatchSettings(values, process.env);
		const content = event?.content ?? {};
		const result = await notifyGitHub(
			settings,
			{
				action,
				collection: typeof event?.collection === "string" ? event.collection : "",
				id: typeof content.id === "string" ? content.id : "",
				slug: typeof content.slug === "string" ? content.slug : "",
			},
			ctx.http?.fetch ? ctx.http.fetch.bind(ctx.http) : globalThis.fetch,
		);
		if (result.skipped) {
			ctx.log.info(`GitHub dispatch skipped: ${result.reason}`);
			return;
		}
		if (!result.ok) {
			ctx.log.error("GitHub dispatch failed", {
				status: result.status,
				body: result.body,
			});
			return;
		}
		ctx.log.info("GitHub dispatch accepted", {
			action,
			collection: event?.collection,
			status: result.status,
		});
	} catch (error) {
		ctx.log.error("GitHub dispatch error", {
			message: error instanceof Error ? error.message : String(error),
		});
	}
}

function firstText(...values) {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

/**
 * Accept what people paste into the repository field: a GitHub URL, a
 * trailing .git or slash, or full-width spaces. Anything that is still
 * not owner/name is left for buildDispatchRequest to reject.
 */
export function normalizeRepository(value) {
	return value
		.replace(/[\s　]+/g, "")
		.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "");
}

/**
 * Merge the admin form with Worker secrets. Settings win when they are set.
 * An empty form field falls through to the environment, then to the default.
 */
export function resolveDispatchSettings(values = {}, env = {}) {
	const enabled = values.enabled === false ? false : true;
	return {
		enabled,
		repository: normalizeRepository(firstText(values.repository, env.GITHUB_DISPATCH_REPOSITORY)),
		token: firstText(values.token, env.GITHUB_DISPATCH_TOKEN),
		mode: firstText(values.mode, env.GITHUB_DISPATCH_MODE) || "workflow_dispatch",
		workflow: firstText(values.workflow, env.GITHUB_DISPATCH_WORKFLOW) || DEFAULT_WORKFLOW,
		ref: firstText(values.ref, env.GITHUB_DISPATCH_REF) || DEFAULT_REF,
		eventType: firstText(values.eventType, env.GITHUB_DISPATCH_EVENT) || DEFAULT_EVENT,
		collections: firstText(values.collections, env.GITHUB_DISPATCH_COLLECTIONS) || DEFAULT_COLLECTIONS,
	};
}

export function buildDispatchRequest(settings, payload) {
	if (!settings.enabled) return { error: "disabled" };
	if (!settings.token) return { error: "missing token" };
	if (!REPOSITORY_PATTERN.test(settings.repository)) return { error: "invalid repository" };

	const allow = new Set(
		settings.collections
			.split(",")
			.map((part) => part.trim())
			.filter(Boolean),
	);
	if (payload.collection && !allow.has(payload.collection)) return { error: "collection not selected" };

	const headers = {
		Accept: "application/vnd.github+json",
		Authorization: `Bearer ${settings.token}`,
		"Content-Type": "application/json",
		"User-Agent": "emdash-test-github-dispatch",
		"X-GitHub-Api-Version": "2022-11-28",
	};
	const repo = settings.repository;

	if (settings.mode === "repository_dispatch") {
		return {
			url: `https://api.github.com/repos/${repo}/dispatches`,
			init: {
				method: "POST",
				headers,
				body: JSON.stringify({
					event_type: settings.eventType,
					client_payload: payload,
				}),
			},
		};
	}

	const workflow = encodeURIComponent(settings.workflow);
	return {
		url: `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
		init: {
			method: "POST",
			headers,
			body: JSON.stringify({
				ref: settings.ref,
				inputs: {
					action: payload.action || "publish",
					collection: payload.collection || "",
					id: payload.id || "",
					slug: payload.slug || "",
				},
			}),
		},
	};
}

export async function notifyGitHub(settings, payload, fetchImpl = globalThis.fetch) {
	const request = buildDispatchRequest(settings, payload);
	if (request.error) return { skipped: true, reason: request.error };
	const response = await fetchImpl(request.url, request.init);
	const body = await response.text();
	return {
		skipped: false,
		ok: response.ok,
		status: response.status,
		body: body.slice(0, 500),
	};
}
