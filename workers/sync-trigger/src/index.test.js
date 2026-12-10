import assert from "node:assert/strict";
import test from "node:test";

import worker, { API_VERSION, configProblems, startSyncCheck } from "./index.js";

const env = { GITHUB_TOKEN: "test-token", GITHUB_REPO: "midoro-web/emdash-test", WORKFLOW: "sync-check.yml", REF: "main" };

function recorder(response = new Response(null, { status: 204 })) {
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push({ url, init });
		return response;
	};
	return { calls, fetchImpl };
}

test("starts the sync check on main with workflow_dispatch", async () => {
	const { calls, fetchImpl } = recorder();
	assert.equal(await startSyncCheck(env, fetchImpl), 204);
	assert.equal(calls.length, 1);
	const { url, init } = calls[0];
	assert.equal(url, "https://api.github.com/repos/midoro-web/emdash-test/actions/workflows/sync-check.yml/dispatches");
	assert.equal(init.method, "POST");
	assert.equal(init.headers.Authorization, "Bearer test-token");
	assert.equal(init.headers["X-GitHub-Api-Version"], API_VERSION);
	assert.ok(init.headers["User-Agent"]);
	assert.deepEqual(JSON.parse(init.body), { ref: "main" });
});

test("a refused request fails the cron run without leaking the token", async () => {
	const { fetchImpl } = recorder(new Response('{"message":"Bad credentials"}', { status: 401 }));
	await assert.rejects(startSyncCheck(env, fetchImpl), (error) => {
		assert.match(error.message, /401 .*Bad credentials/);
		assert.doesNotMatch(error.message, /test-token/);
		return true;
	});
});

test("missing settings are reported and nothing is sent", async () => {
	assert.deepEqual(configProblems(env), []);
	const { calls, fetchImpl } = recorder();
	await assert.rejects(startSyncCheck({ ...env, GITHUB_TOKEN: "", GITHUB_REPO: "not a repo" }, fetchImpl), /GITHUB_TOKEN is missing; GITHUB_REPO must be owner\/name/);
	assert.equal(calls.length, 0);
});

test("the scheduled handler keeps the Worker alive until the request finishes", () => {
	const waited = [];
	worker.scheduled({}, { ...env, GITHUB_TOKEN: "" }, { waitUntil: (promise) => waited.push(promise.catch(() => {})) });
	assert.equal(waited.length, 1);
	return Promise.all(waited);
});
