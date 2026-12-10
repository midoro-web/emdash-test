import { definePlugin } from "emdash";

// Publishing approval for posts.
//
// - An Admin may publish or schedule a post without approval.
// - Anyone else needs an approval of the exact saved content being published
//   (the fields and the slug), recorded by an Admin who is not the post's author.
// - Saving changed content needs a new approval. A save that changes nothing
//   keeps the approval: the admin's publish button saves the editor's content
//   right before it publishes, which creates a new revision every time.
// - Scheduled posts are checked when they are scheduled, so the scheduler's
//   own publish at the due time is let through.
//
// Admins approve from the "公開承認" panel in the post editor; the "承認待ち"
// page lists posts with changes that are not approved yet.

export const ADMIN = 50;
const COLLECTIONS = new Set(["posts"]);
const MAX_LISTED = 500;
const CAPABILITIES = ["content:read", "content:revisions:read", "hooks.content-policy:register"];

export function approvalPlugin() {
	return {
		id: "approval",
		displayName: "公開承認",
		description: "Admin 以外が記事を公開・予約するには、作成者以外の Admin の承認を必要にします。",
		version: "1.1.0",
		format: "native",
		entrypoint: "@emdash-test/approval",
		capabilities: CAPABILITIES,
	};
}

function withoutInternalFields(data) {
	return Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !key.startsWith("_")));
}

/**
 * The saved content a publish would put live: the live fields overlaid with
 * the draft revision's fields, and the draft's staged slug. This matches what
 * EmDash passes to the publish policy.
 */
export function savedContent(item, draftData) {
	return {
		slug: typeof draftData?._slug === "string" ? draftData._slug : (item?.slug ?? null),
		data: withoutInternalFields({ ...(item?.data ?? {}), ...withoutInternalFields(draftData) }),
	};
}

function canonical(value) {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
	}
	return value;
}

/** Identifies one saved content: the same fields and slug give the same key. */
export async function contentKey(content) {
	const text = JSON.stringify(canonical({ slug: content?.slug ?? null, data: withoutInternalFields(content?.data) }));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Decide whether a publish or schedule may go ahead, given the key of the
 * content being published. Returns undefined to allow, or the reason to show
 * the editor.
 */
export function policyDecision(event, approval, currentKey) {
	if (!COLLECTIONS.has(event.collection)) return undefined;
	// The approval was checked when the post was scheduled.
	if (event.origin?.source === "scheduler") return undefined;
	if ((event.actor?.role ?? 0) >= ADMIN) return undefined;
	const item = event.content ?? {};
	if (approval && approval.contentKey === currentKey && approval.approverId !== item.authorId) {
		return undefined;
	}
	return approval && approval.contentKey !== currentKey
		? "承認のあとに記事が変更されています。Admin に、今の内容で承認し直してもらってから公開してください。"
		: "この記事は Admin の承認が必要です。Admin が「公開承認」パネルで承認してから公開してください。";
}

/** Can this user approve this post? */
export function canApprove(user, item) {
	if (!user || user.role < ADMIN) return { ok: false, reason: "承認できるのは Admin だけです。" };
	if (item.authorId && user.id === item.authorId) {
		return { ok: false, reason: "自分が作成した記事は承認できません。別の Admin が承認してください。" };
	}
	return { ok: true };
}

export function createPlugin() {
	return definePlugin({
		id: "approval",
		displayName: "公開承認",
		description: "Admin 以外が記事を公開・予約するには、作成者以外の Admin の承認を必要にします。",
		version: "1.1.0",
		capabilities: CAPABILITIES,
		storage: {
			approvals: { indexes: ["approvedAt"] },
		},
		admin: {
			editorPanels: [{ id: "approval", title: "公開承認", route: "editor/approval", collections: ["posts"] }],
			pages: [{ path: "/pending", label: "承認待ち" }],
		},
		hooks: {
			"content:beforePublish": (event, ctx) => checkPolicy(event, ctx),
			"content:beforeSchedule": (event, ctx) => checkPolicy(event, ctx),
		},
		routes: {
			"editor/approval": {
				permission: "content:read",
				handler: (routeCtx) => editorPanel(routeCtx),
			},
			admin: {
				permission: "content:read",
				handler: (routeCtx) => pendingPage(routeCtx),
			},
		},
	});
}

async function checkPolicy(event, ctx) {
	const approval = event.content?.id ? await ctx.storage.approvals.get(String(event.content.id)) : null;
	const reason = policyDecision(event, approval, await contentKey(event.content));
	if (!reason) return undefined;
	ctx.log.info("Publish blocked: not approved", { collection: event.collection, id: event.content?.id });
	return { cancel: true, reason };
}

/** The key of the post's saved content, or null when its draft cannot be read. */
async function savedContentKey(ctx, collection, item) {
	if (!item.draftRevisionId) return contentKey(savedContent(item, null));
	const revision = await ctx.content.getRevision?.(collection, item.id, item.draftRevisionId);
	return revision ? contentKey(savedContent(item, revision.data)) : null;
}

function formatTime(value) {
	try {
		return new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
	} catch {
		return String(value);
	}
}

async function editorPanel(ctx) {
	const entry = ctx.ui?.entry;
	if (!entry || !COLLECTIONS.has(entry.collection)) return { blocks: [] };
	const item = await ctx.content.get(entry.collection, entry.id);
	if (!item) return { blocks: [{ type: "context", text: "記事を読み込めませんでした。" }] };
	const key = await savedContentKey(ctx, entry.collection, item);
	if (!key) return { blocks: [{ type: "context", text: "記事の下書きを読み込めませんでした。" }] };

	const interaction = ctx.input ?? {};
	let toast;
	if (interaction.type === "block_action" && (interaction.action_id === "approve" || interaction.action_id === "revoke")) {
		const allowed = canApprove(ctx.user, item);
		if (!allowed.ok) {
			toast = { type: "error", message: allowed.reason };
		} else if (interaction.action_id === "approve") {
			await ctx.storage.approvals.put(item.id, {
				entryId: item.id,
				contentKey: key,
				approverId: ctx.user.id,
				approverName: ctx.user.name || ctx.user.email,
				approvedAt: new Date().toISOString(),
			});
			ctx.log.info("Approved", { id: item.id, by: ctx.user.id });
			toast = { type: "success", message: "この版を承認しました。" };
		} else {
			await ctx.storage.approvals.delete(item.id);
			toast = { type: "info", message: "承認を取り消しました。" };
		}
	}

	const approval = await ctx.storage.approvals.get(item.id);
	const current = approval && approval.contentKey === key;
	const blocks = [];
	if (current) {
		blocks.push({
			type: "banner",
			title: "承認済み",
			description: `${approval.approverName} が ${formatTime(approval.approvedAt)} に、今の版を承認しました。公開・予約できます。`,
		});
	} else if (approval) {
		blocks.push({
			type: "banner",
			variant: "alert",
			title: "承認のあとに変更されています",
			description: "前の内容は承認されていましたが、その後に内容が変わりました。公開するには、今の版の承認が必要です。",
		});
	} else {
		blocks.push({
			type: "banner",
			variant: "alert",
			title: "未承認",
			description: "Admin 以外がこの記事を公開・予約するには、作成者以外の Admin の承認が必要です。",
		});
	}

	const user = ctx.user;
	if (user && user.role >= ADMIN) {
		const allowed = canApprove(user, item);
		if (allowed.ok) {
			const elements = [];
			if (!current) {
				elements.push({
					type: "button",
					label: "今の版を承認する",
					action_id: "approve",
					style: "primary",
					confirm: {
						title: "この版を承認しますか？",
						text: "保存済みの今の内容に対して承認します。承認のあとに内容が変わると、承認し直しが必要です。",
						confirm: "承認する",
						deny: "やめる",
					},
				});
			}
			if (approval) elements.push({ type: "button", label: "承認を取り消す", action_id: "revoke" });
			blocks.push({ type: "actions", elements });
		} else {
			blocks.push({ type: "context", text: allowed.reason });
		}
		blocks.push({ type: "context", text: "Admin は承認なしでも公開できます（緊急時用）。" });
	}
	blocks.push({ type: "context", text: "承認の対象は保存済みの内容です。編集中の内容は、保存してから承認してください。" });
	return toast ? { blocks, toast } : { blocks };
}

async function pendingPage(ctx) {
	const items = [];
	let cursor;
	do {
		const page = await ctx.content.list("posts", { limit: 100, cursor });
		items.push(...page.items);
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor && items.length < MAX_LISTED);

	// A post has unpublished work when it was never published or has a draft.
	const candidates = items.filter((item) => item.status !== "published" || item.draftRevisionId);
	const approvals = await ctx.storage.approvals.getMany(candidates.map((item) => item.id));
	const keys = await Promise.all(candidates.map((item) => savedContentKey(ctx, "posts", item)));
	const pending = candidates.filter((item, index) => !keys[index] || approvals.get(item.id)?.contentKey !== keys[index]);

	return {
		blocks: [
			{ type: "header", text: "承認待ちの記事" },
			{
				type: "context",
				text: "まだ公開されていない記事と、公開中の記事の未公開の変更のうち、今の版が承認されていないものです。記事を開き、右側の「公開承認」パネルで承認します。",
			},
			pending.length === 0
				? { type: "empty", title: "承認待ちの記事はありません", size: "base" }
				: {
						type: "table",
						page_action_id: "pending_page",
						columns: [
							{ key: "title", label: "タイトル" },
							{ key: "state", label: "状態" },
							{ key: "updated", label: "最終更新" },
							{ key: "approval", label: "承認" },
						],
						rows: pending.map((item) => ({
							title: String(item.data?.title ?? item.slug ?? item.id),
							state: item.status === "published" ? "公開中（未公開の変更あり）" : item.scheduledAt ? "予約済み" : "下書き",
							updated: formatTime(item.updatedAt),
							approval: approvals.get(item.id) ? "承認後に変更あり" : "未承認",
						})),
					},
		],
	};
}
