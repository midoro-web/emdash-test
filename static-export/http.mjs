// Shared HTTP helpers for talking to an EmDash site behind Cloudflare Access.

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// Response headers that tell Cloudflare Access apart from the EmDash API.
// Set-Cookie and anything else that could carry a credential is left out.
const DIAGNOSTIC_HEADERS = [
	"cf-mitigated",
	"cf-ray",
	"server",
	"content-type",
	"location",
	"www-authenticate",
	"cf-access-domain",
	"cf-cache-status",
];

/**
 * Parse EMDASH_HEADERS into a header record.
 * Accepts "Name: Value" pairs separated by LF, CRLF, CR, or a literal "\n"
 * (a secret pasted as one line). Surrounding whitespace, a BOM, and quotes
 * around a value are dropped. Lines that are not valid headers are skipped
 * with a warning that names the line number, never the value.
 */
export function parseHeaders(raw, warn = console.warn) {
	const result = {};
	if (!raw) return result;
	const lines = String(raw)
		.replace(/^﻿/, "")
		.split(/\r\n|\r|\n|\\n/);
	lines.forEach((line, index) => {
		if (!line.trim()) return;
		const colon = line.indexOf(":");
		const name = colon === -1 ? "" : line.slice(0, colon).trim();
		let value = colon === -1 ? "" : line.slice(colon + 1).trim();
		if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1).trim();
		if (!name || !TOKEN.test(name)) {
			warn(`EMDASH_HEADERS line ${index + 1} is not "Name: Value". Skipped.`);
			return;
		}
		if (!value) warn(`EMDASH_HEADERS ${name} has an empty value.`);
		result[name] = value;
	});
	return result;
}

/** Describe parsed headers without printing their values. */
export function describeHeaders(headers) {
	const names = Object.keys(headers);
	if (!names.length) return "EMDASH_HEADERS: none";
	const parts = names.map((name) => {
		const value = headers[name];
		const hint = /^cf-access-client-id$/i.test(name) && !value.endsWith(".access") ? ", does not end in .access" : "";
		return `${name} (${value.length} chars${hint})`;
	});
	const lower = names.map((name) => name.toLowerCase());
	const id = lower.includes("cf-access-client-id");
	const secret = lower.includes("cf-access-client-secret");
	const missing = id !== secret ? ` -- ${id ? "CF-Access-Client-Secret" : "CF-Access-Client-Id"} is missing` : "";
	return `EMDASH_HEADERS: ${parts.join(", ")}${missing}`;
}

/**
 * Explain a failed or redirected response: status, the Cloudflare and
 * routing headers, the first part of the body, and a guess at whether
 * Cloudflare Access or the EmDash API produced it.
 */
export async function describeResponse(request, response) {
	const lines = [`${request.method} ${redact(request.url)} -> HTTP ${response.status} ${response.statusText}`.trim()];
	if (response.redirected) lines.push(`  final URL: ${redact(response.url)}`);
	const sent = [...request.headers.keys()].map((name) => (name === "authorization" ? "authorization (Bearer)" : name));
	lines.push(`  request headers sent: ${sent.join(", ") || "none"}`);
	for (const name of DIAGNOSTIC_HEADERS) {
		const value = response.headers.get(name);
		if (value) lines.push(`  ${name}: ${value}`);
	}
	let body = "";
	try {
		body = await response.clone().text();
	} catch {
		body = "";
	}
	const snippet = body.replace(/\s+/g, " ").trim().slice(0, 400);
	lines.push(`  body: ${snippet || "(empty)"}`);
	lines.push(`  source: ${classify(response, body)}`);
	return lines.join("\n");
}

function classify(response, body) {
	const finalHost = safeHost(response.url);
	const access = "Cloudflare Access (the request did not pass an Access policy; check the Service Auth policy and EMDASH_HEADERS)";
	if (response.headers.get("cf-mitigated") || finalHost.endsWith(".cloudflareaccess.com")) return access;
	let json;
	try {
		json = JSON.parse(body);
	} catch {
		json = undefined;
	}
	// Access answers a rejected service token with JSON carrying the
	// application's aud tag, and with a cf-access-domain header.
	if (response.headers.get("cf-access-domain") || (json && typeof json === "object" && "aud" in json)) return access;
	if (/cloudflareaccess\.com|cloudflare access|cf-access|Forbidden.*cloudflare/i.test(body)) {
		return "Cloudflare Access (Access error page)";
	}
	if (json && typeof json === "object" && json.error) {
		return `EmDash API (error code ${json.error.code ?? "unknown"}) -- Access let the request through; check EMDASH_TOKEN and its scopes`;
	}
	if (/text\/html/i.test(response.headers.get("content-type") || "")) {
		return "HTML page, probably Cloudflare (Access or WAF) rather than the EmDash API";
	}
	return "unknown";
}

function safeHost(url) {
	try {
		return new URL(url).hostname;
	} catch {
		return "";
	}
}

function redact(url) {
	try {
		const parsed = new URL(url);
		parsed.search = "";
		return parsed.href;
	} catch {
		return url;
	}
}

/** EmDash client interceptor that logs failed and redirected responses. */
export function diagnosticsInterceptor(log = console.error) {
	return async (request, next) => {
		const response = await next(request);
		if (!response.ok || response.redirected) log(await describeResponse(request, response));
		return response;
	};
}
