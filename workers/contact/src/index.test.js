import assert from "node:assert/strict";
import test from "node:test";

import { handleRequest } from "./index.js";

const ORIGIN = "https://test-cyujo.com";

function env(overrides = {}) {
	return {
		ALLOWED_ORIGINS: ORIGIN,
		TURNSTILE_HOSTNAMES: "test-cyujo.com",
		RESEND_API_KEY: "re_test",
		TURNSTILE_SECRET_KEY: "ts_secret",
		CONTACT_TO: "owner@example.com, staff@example.com",
		CONTACT_FROM: "Blog <noreply@example.com>",
		...overrides,
	};
}

function submission(fields = {}, origin = ORIGIN) {
	const form = new FormData();
	const values = {
		name: "山田 太郎",
		email: "taro@example.jp",
		subject: "記事について",
		message: "こんにちは。\r\n質問があります。",
		"cf-turnstile-response": "token-ok",
		...fields,
	};
	for (const [key, value] of Object.entries(values)) form.set(key, value);
	const headers = { "CF-Connecting-IP": "203.0.113.5" };
	if (origin) headers.Origin = origin;
	return new Request("https://contact.example.workers.dev/", { method: "POST", body: form, headers });
}

/** Fake Turnstile and Resend; records what was sent. */
function fakeFetch({ turnstile = { success: true, hostname: "test-cyujo.com" }, resendStatus = 200 } = {}) {
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push({ url, init });
		if (url.includes("siteverify")) return Response.json(turnstile);
		return new Response(JSON.stringify({ id: "email_1" }), { status: resendStatus });
	};
	return { fetchImpl, calls, sent: () => calls.filter((call) => call.url.includes("resend")) };
}

test("a valid message is mailed to the site owner with the visitor as Reply-To", async () => {
	const fake = fakeFetch();
	const response = await handleRequest(submission(), env(), fake.fetchImpl);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true });
	assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);

	const [mail] = fake.sent();
	assert.equal(mail.init.headers.Authorization, "Bearer re_test");
	const body = JSON.parse(mail.init.body);
	assert.deepEqual(body.to, ["owner@example.com", "staff@example.com"]);
	assert.deepEqual(body.reply_to, ["taro@example.jp"]);
	assert.equal(body.from, "Blog <noreply@example.com>");
	assert.equal(body.subject, "[お問い合わせ] 記事について");
	assert.match(body.text, /お名前: 山田 太郎/);
	assert.match(body.text, /こんにちは。\n質問があります。/);
	assert.equal(body.text.includes("\r"), false);

	const verify = JSON.parse(fake.calls[0].init.body);
	assert.equal(verify.secret, "ts_secret");
	assert.equal(verify.remoteip, "203.0.113.5");
});

test("other origins and methods are refused before anything is sent", async () => {
	const fake = fakeFetch();
	assert.equal((await handleRequest(submission({}, "https://evil.example"), env(), fake.fetchImpl)).status, 403);
	assert.equal((await handleRequest(submission({}, null), env(), fake.fetchImpl)).status, 403);
	const get = new Request("https://contact.example.workers.dev/", { headers: { Origin: ORIGIN } });
	assert.equal((await handleRequest(get, env(), fake.fetchImpl)).status, 405);
	assert.equal(fake.calls.length, 0);

	const preflight = new Request("https://contact.example.workers.dev/", { method: "OPTIONS", headers: { Origin: ORIGIN } });
	const response = await handleRequest(preflight, env(), fake.fetchImpl);
	assert.equal(response.status, 204);
	assert.match(response.headers.get("Access-Control-Allow-Methods"), /POST/);
});

test("missing or malformed fields are named and nothing is sent", async () => {
	const fake = fakeFetch();
	const response = await handleRequest(
		submission({ name: "", email: "not-an-address", message: " " }),
		env(),
		fake.fetchImpl,
	);
	assert.equal(response.status, 400);
	assert.deepEqual((await response.json()).fields, ["name", "email", "message"]);
	assert.equal(fake.calls.length, 0);

	const long = await handleRequest(submission({ message: "あ".repeat(5001) }), env(), fake.fetchImpl);
	assert.deepEqual((await long.json()).fields, ["message"]);
});

test("header-breaking characters in single-line fields are flattened", async () => {
	const fake = fakeFetch();
	await handleRequest(submission({ subject: "件名\r\nBcc: victim@example.com" }), env(), fake.fetchImpl);
	const body = JSON.parse(fake.sent()[0].init.body);
	assert.equal(body.subject, "[お問い合わせ] 件名 Bcc: victim@example.com");
	assert.equal(body.bcc, undefined);
});

test("a failed or foreign Turnstile token is rejected", async () => {
	for (const turnstile of [{ success: false }, { success: true, hostname: "other.example" }]) {
		const fake = fakeFetch({ turnstile });
		const response = await handleRequest(submission(), env(), fake.fetchImpl);
		assert.equal(response.status, 400);
		assert.equal((await response.json()).error, "verification_failed");
		assert.equal(fake.sent().length, 0);
	}
	const fake = fakeFetch();
	const noToken = await handleRequest(submission({ "cf-turnstile-response": "" }), env(), fake.fetchImpl);
	assert.equal(noToken.status, 400);
	assert.equal(fake.calls.length, 0);
});

test("the hidden field makes a bot think it worked without sending", async () => {
	const fake = fakeFetch();
	const response = await handleRequest(submission({ website: "http://spam.example" }), env(), fake.fetchImpl);
	assert.equal(response.status, 200);
	assert.equal(fake.calls.length, 0);
});

test("rate limits answer 429 before Turnstile or Resend are called", async () => {
	const fake = fakeFetch();
	const blocked = { limit: async () => ({ success: false }) };
	const open = { limit: async () => ({ success: true }) };
	for (const limiters of [
		{ CONTACT_IP_LIMITER: blocked, CONTACT_GLOBAL_LIMITER: open },
		{ CONTACT_IP_LIMITER: open, CONTACT_GLOBAL_LIMITER: blocked },
	]) {
		const response = await handleRequest(submission(), env(limiters), fake.fetchImpl);
		assert.equal(response.status, 429);
	}
	assert.equal(fake.calls.length, 0);
});

test("a missing secret or a Resend error is reported, not hidden", async () => {
	const fake = fakeFetch();
	const unconfigured = await handleRequest(submission(), env({ RESEND_API_KEY: "" }), fake.fetchImpl);
	assert.equal(unconfigured.status, 503);
	assert.equal(fake.calls.length, 0);

	const failing = fakeFetch({ resendStatus: 422 });
	const originalError = console.error;
	console.error = () => {};
	try {
		const response = await handleRequest(submission(), env(), failing.fetchImpl);
		assert.equal(response.status, 502);
		assert.equal((await response.json()).error, "send_failed");
	} finally {
		console.error = originalError;
	}
});

test("malformed addresses in the secrets are named in the log before Resend sees them", async () => {
	const logged = [];
	const originalError = console.error;
	console.error = (message) => logged.push(message);
	try {
		for (const overrides of [
			{ CONTACT_TO: '"owner@example.com"' },
			{ CONTACT_TO: "owner＠example.com" },
			{ CONTACT_FROM: "Blog noreply@example.com" },
		]) {
			const fake = fakeFetch();
			const response = await handleRequest(submission(), env(overrides), fake.fetchImpl);
			assert.equal(response.status, 503);
			assert.equal(fake.calls.length, 0);
		}
	} finally {
		console.error = originalError;
	}
	assert.match(logged[0], /CONTACT_TO must be/);
	assert.match(logged[1], /CONTACT_TO must be/);
	assert.match(logged[2], /CONTACT_FROM must be/);
	assert.equal(logged.join("").includes("owner"), false);

	const fake = fakeFetch();
	const ok = await handleRequest(
		submission(),
		env({ CONTACT_FROM: "My Blog お問い合わせ <emdash-test-send@test-cyujo.com>", CONTACT_TO: "a@example.com,b@example.com" }),
		fake.fetchImpl,
	);
	assert.equal(ok.status, 200);
});
