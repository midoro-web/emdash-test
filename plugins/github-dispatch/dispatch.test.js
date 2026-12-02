import assert from "node:assert/strict";
import test from "node:test";

import { buildDispatchRequest, notifyGitHub, resolveDispatchSettings } from "./index.js";

const payload = {
	action: "publish",
	collection: "posts",
	id: "01POST",
	slug: "hello",
};

test("workflow_dispatch is the default and does not put the token in the URL", () => {
	const settings = resolveDispatchSettings(
		{},
		{
			GITHUB_DISPATCH_REPOSITORY: "midoro-web/emdash-test",
			GITHUB_DISPATCH_TOKEN: "ghp_example",
		},
	);
	const request = buildDispatchRequest(settings, payload);
	assert.equal(
		request.url,
		"https://api.github.com/repos/midoro-web/emdash-test/actions/workflows/publish-xserver.yml/dispatches",
	);
	assert.equal(request.init.headers.Authorization, "Bearer ghp_example");
	assert.equal(JSON.parse(request.init.body).ref, "main");
	assert.equal(JSON.parse(request.init.body).inputs.slug, "hello");
	assert.equal(request.url.includes("ghp_example"), false);
});

test("repository_dispatch uses the configured event type", () => {
	const settings = resolveDispatchSettings({
		repository: "midoro-web/emdash-test",
		token: "ghp_example",
		mode: "repository_dispatch",
		eventType: "emdash-publish",
	});
	const request = buildDispatchRequest(settings, payload);
	assert.equal(request.url, "https://api.github.com/repos/midoro-web/emdash-test/dispatches");
	assert.equal(JSON.parse(request.init.body).event_type, "emdash-publish");
});

test("a collection outside the allow list is skipped", () => {
	const settings = resolveDispatchSettings({
		repository: "midoro-web/emdash-test",
		token: "ghp_example",
		collections: "posts",
	});
	const request = buildDispatchRequest(settings, { ...payload, collection: "pages" });
	assert.equal(request.error, "collection not selected");
});

test("repository names that could change the request path are rejected", () => {
	const settings = resolveDispatchSettings({
		repository: "midoro-web/emdash-test/extra",
		token: "ghp_example",
	});
	assert.equal(buildDispatchRequest(settings, payload).error, "invalid repository");
});

test("notifyGitHub treats GitHub's 204 as success", async () => {
	const settings = resolveDispatchSettings({
		repository: "midoro-web/emdash-test",
		token: "ghp_example",
	});
	const result = await notifyGitHub(settings, payload, async () => ({
		ok: true,
		status: 204,
		text: async () => "",
	}));
	assert.equal(result.ok, true);
	assert.equal(result.status, 204);
});

test("a pasted GitHub URL in the repository field still dispatches", () => {
	for (const repository of [
		"https://github.com/midoro-web/emdash-test",
		"https://github.com/midoro-web/emdash-test/",
		"github.com/midoro-web/emdash-test.git",
		"　midoro-web/emdash-test ",
	]) {
		const settings = resolveDispatchSettings({ repository, token: "ghp_example" });
		assert.equal(settings.repository, "midoro-web/emdash-test", repository);
		assert.equal(
			buildDispatchRequest(settings, payload).url,
			"https://api.github.com/repos/midoro-web/emdash-test/actions/workflows/publish-xserver.yml/dispatches",
		);
	}
	const other = resolveDispatchSettings({ repository: "https://gitlab.com/midoro-web/emdash-test", token: "ghp_example" });
	assert.equal(buildDispatchRequest(other, payload).error, "invalid repository");
});
