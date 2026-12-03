// Contact form endpoint for the static site on Xserver.
//
// The form on /contact/ posts multipart form data here. The Worker checks the
// origin, limits how often messages can be sent, verifies the Turnstile token,
// and mails the message to CONTACT_TO through Resend with the visitor's
// address as Reply-To. Nothing is stored. With AUTO_REPLY on, the visitor
// also gets a fixed acknowledgement that carries none of what they typed, so
// the form cannot be used to mail chosen text to a third party.

const RESEND_URL = "https://api.resend.com/emails";
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const LIMITS = { name: 100, email: 254, subject: 150, message: 5000 };
const EMAIL = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/;

export default {
	fetch: (request, env) => handleRequest(request, env),
};

export async function handleRequest(request, env, fetchImpl = fetch) {
	const cors = corsHeaders(request, env);
	if (request.method === "OPTIONS") {
		return new Response(null, { status: cors ? 204 : 403, headers: cors ?? {} });
	}
	if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, cors);
	if (!cors) return json({ ok: false, error: "origin_not_allowed" }, 403);

	const problems = configProblems(env);
	if (problems.length) {
		console.error(`Contact form is not configured: ${problems.join("; ")}.`);
		return json({ ok: false, error: "not_configured" }, 503, cors);
	}

	const ip = request.headers.get("CF-Connecting-IP") || "";
	if (!(await allowed(env.CONTACT_IP_LIMITER, `ip:${ip}`)) || !(await allowed(env.CONTACT_GLOBAL_LIMITER, "all"))) {
		return json({ ok: false, error: "rate_limited" }, 429, cors);
	}

	let form;
	try {
		form = await request.formData();
	} catch {
		return json({ ok: false, error: "bad_request" }, 400, cors);
	}
	const fields = readFields(form);

	// Bots fill the hidden field. Answer as if it worked so they move on.
	if (fields.website) {
		console.log("Dropped a submission with the hidden field filled.");
		return json({ ok: true }, 200, cors);
	}

	const invalid = validate(fields);
	if (invalid.length) return json({ ok: false, error: "invalid", fields: invalid }, 400, cors);

	const verified = await verifyTurnstile(fields.token, ip, env, fetchImpl);
	if (!verified) return json({ ok: false, error: "verification_failed" }, 400, cors);

	const sent = await sendMail(buildEmail(fields, env, { origin: request.headers.get("Origin"), ip }), env, fetchImpl);
	if (!sent.ok) return json({ ok: false, error: "send_failed" }, 502, cors);
	console.log(`Contact message sent (Resend id ${sent.id}).`);

	// The owner has the message, so a failed acknowledgement is only logged.
	if (autoReplyEnabled(env)) {
		const reply = await sendMail(buildAutoReply(fields, env), env, fetchImpl);
		if (reply.ok) console.log(`Auto-reply sent (Resend id ${reply.id}).`);
	}
	return json({ ok: true }, 200, cors);
}

async function sendMail(email, env, fetchImpl) {
	const response = await fetchImpl(RESEND_URL, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${env.RESEND_API_KEY}`,
			"Content-Type": "application/json",
			"User-Agent": "emdash-test-contact/1.0",
		},
		body: JSON.stringify(email),
	});
	const text = await response.text();
	if (!response.ok) {
		console.error(`Resend returned HTTP ${response.status}: ${text.slice(0, 300)}`);
		return { ok: false };
	}
	let id = "unknown";
	try {
		id = JSON.parse(text).id || id;
	} catch {
		// Keep "unknown".
	}
	return { ok: true, id };
}

export function autoReplyEnabled(env) {
	return env.AUTO_REPLY === "true" || env.AUTO_REPLY === "1";
}

/**
 * The acknowledgement to the visitor. Only fixed text from the Worker's
 * settings: nothing the visitor typed (name, subject, message) goes into it,
 * so the form cannot be used to send someone else a message of a stranger's
 * choosing.
 */
export function buildAutoReply(fields, env) {
	return {
		from: env.CONTACT_FROM,
		to: [fields.email],
		subject: env.AUTO_REPLY_SUBJECT || "お問い合わせを受け付けました",
		text:
			env.AUTO_REPLY_TEXT ||
			"お問い合わせありがとうございます。内容を確認のうえ、担当者よりご連絡します。\n\nこのメールは送信専用のため、返信いただいてもお答えできません。",
	};
}

/**
 * Missing or malformed secrets, described without their values. Catches a
 * pasted quote or full-width character before Resend rejects the message.
 */
export function configProblems(env) {
	const problems = ["RESEND_API_KEY", "TURNSTILE_SECRET_KEY", "CONTACT_TO", "CONTACT_FROM"]
		.filter((name) => !env[name])
		.map((name) => `${name} is missing`);
	const to = list(env.CONTACT_TO);
	if (env.CONTACT_TO && (!to.length || !to.every(isAddress))) {
		problems.push("CONTACT_TO must be email@example.com, or several separated by commas");
	}
	if (env.CONTACT_FROM && !isAddress(String(env.CONTACT_FROM).trim())) {
		problems.push('CONTACT_FROM must be "Name <email@example.com>" or email@example.com');
	}
	return problems;
}

/** email@example.com or Name <email@example.com>, as Resend accepts. */
function isAddress(value) {
	const named = /^[^<>]*<([^<>]+)>$/.exec(value);
	return EMAIL.test(named ? named[1] : value);
}

/** CORS headers for an allowed Origin, or null. */
export function corsHeaders(request, env) {
	const origin = request.headers.get("Origin");
	const allowedOrigins = list(env.ALLOWED_ORIGINS);
	if (!origin || !allowedOrigins.includes(origin)) return null;
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": "POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type",
		"Access-Control-Max-Age": "86400",
		Vary: "Origin",
	};
}

/** Trimmed form fields. Single-line fields lose control characters. */
export function readFields(form) {
	const get = (name) => {
		const value = form.get(name);
		return typeof value === "string" ? value : "";
	};
	const line = (name) => get(name).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
	return {
		name: line("name"),
		email: line("email"),
		subject: line("subject"),
		message: get("message").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim(),
		website: line("website"),
		token: line("cf-turnstile-response"),
	};
}

/** Names of the fields that are missing, too long, or malformed. */
export function validate(fields) {
	const invalid = [];
	if (!fields.name || fields.name.length > LIMITS.name) invalid.push("name");
	if (!EMAIL.test(fields.email) || fields.email.length > LIMITS.email) invalid.push("email");
	if (fields.subject.length > LIMITS.subject) invalid.push("subject");
	if (!fields.message || fields.message.length > LIMITS.message) invalid.push("message");
	return invalid;
}

export function buildEmail(fields, env, { origin, ip }) {
	const prefix = env.SUBJECT_PREFIX || "[お問い合わせ]";
	const body = [
		`お名前: ${fields.name}`,
		`メールアドレス: ${fields.email}`,
		`件名: ${fields.subject || "（なし）"}`,
		"",
		fields.message,
		"",
		"---",
		`送信元: ${origin || "不明"}`,
		`IP: ${ip || "不明"}`,
		`日時: ${new Date().toISOString()}`,
		"このメールに返信すると、送信者のアドレスに届きます。",
	].join("\n");
	return {
		from: env.CONTACT_FROM,
		to: list(env.CONTACT_TO),
		reply_to: [fields.email],
		subject: `${prefix} ${fields.subject || fields.name}`,
		text: body,
	};
}

async function verifyTurnstile(token, ip, env, fetchImpl) {
	if (!token || token.length > 2048) return false;
	try {
		const response = await fetchImpl(SITEVERIFY_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip || undefined }),
		});
		const result = await response.json();
		if (!result.success) return false;
		const hostnames = list(env.TURNSTILE_HOSTNAMES);
		return hostnames.length === 0 || hostnames.includes(result.hostname);
	} catch (error) {
		console.error(`Turnstile check failed: ${error instanceof Error ? error.message : error}`);
		return false;
	}
}

/** A missing limiter binding (local tests) allows the request. */
async function allowed(limiter, key) {
	if (!limiter) return true;
	const { success } = await limiter.limit({ key });
	return success;
}

function list(value) {
	return String(value || "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
}

function json(body, status, headers) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...(headers ?? {}) },
	});
}
