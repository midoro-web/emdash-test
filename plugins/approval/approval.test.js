import assert from "node:assert/strict";
import test from "node:test";

import { ADMIN, canApprove, contentKey, policyDecision, savedContent } from "./index.js";

const EDITOR = 40;
const body = [{ _type: "block", _key: "k1", children: [{ _type: "span", _key: "k1:s0", text: "本文" }] }];
const post = { id: "p1", authorId: "editor-1", slug: "hello", data: { title: "記事", content: body } };
const event = (overrides = {}) => ({
	collection: "posts",
	content: post,
	origin: { source: "api" },
	actor: { id: "editor-1", role: EDITOR, source: "api" },
	...overrides,
});
const approvalBy = async (approverId, item = post) => ({ contentKey: await contentKey(item), approverId });
const decide = async (e, approval) => policyDecision(e, approval, await contentKey(e.content));

test("a non-Admin cannot publish a post without approval", async () => {
	assert.match(await decide(event(), null), /Admin の承認が必要/);
});

test("an approval of the current content by another Admin lets the post through", async () => {
	assert.equal(await decide(event(), await approvalBy("admin-1")), undefined);
});

test("a save that changes nothing keeps the approval", async () => {
	// The admin's publish button saves right before publishing: a new revision
	// and version with the same fields, in any key order.
	const resaved = { ...post, draftRevisionId: "rev-3", version: 8, data: { content: body, title: "記事" } };
	assert.equal(await decide(event({ content: resaved }), await approvalBy("admin-1")), undefined);
});

test("changing the content or the slug after approval needs a new approval", async () => {
	const approval = await approvalBy("admin-1");
	const retitled = { ...post, data: { ...post.data, title: "別の記事" } };
	assert.match(await decide(event({ content: retitled }), approval), /承認し直して/);
	const moved = { ...post, slug: "other" };
	assert.match(await decide(event({ content: moved }), approval), /承認し直して/);
});

test("an approval recorded before content keys does not count", async () => {
	assert.match(await decide(event(), { versionKey: "p1:rev-2:7", approverId: "admin-1" }), /承認し直して/);
});

test("the panel's saved content matches what the publish policy sees", async () => {
	// Published post with a draft: live fields overlaid with the draft's, and the staged slug.
	const live = { ...post, data: { title: "公開中", content: body, extra: 1 } };
	const draft = { title: "記事", content: body, _slug: "hello" };
	const policyContent = { ...live, slug: "hello", data: { title: "記事", content: body, extra: 1 } };
	assert.equal(await contentKey(savedContent(live, draft)), await contentKey(policyContent));
	assert.equal(await contentKey(savedContent(post, null)), await contentKey(post));
});

test("an approval recorded by the author does not count", async () => {
	const ownPost = { ...post, authorId: "admin-1" };
	assert.ok(await decide(event({ content: ownPost }), await approvalBy("admin-1", ownPost)));
});

test("Admins may publish without approval, and the scheduler is not checked again", async () => {
	assert.equal(await decide(event({ actor: { id: "admin-1", role: ADMIN, source: "api" } }), null), undefined);
	assert.equal(await decide(event({ origin: { source: "scheduler" }, actor: undefined }), null), undefined);
});

test("pages and requests without a human actor are handled as specified", async () => {
	assert.equal(await decide(event({ collection: "pages" }), null), undefined);
	// Plugin or system publishes have no actor and are not Admin: they need approval.
	assert.ok(await decide(event({ origin: { source: "system" }, actor: undefined }), null));
});

test("only an Admin who is not the author can approve", () => {
	assert.equal(canApprove({ id: "admin-1", role: ADMIN }, post).ok, true);
	assert.match(canApprove({ id: "editor-2", role: EDITOR }, post).reason, /Admin だけ/);
	assert.match(canApprove({ id: "admin-1", role: ADMIN }, { ...post, authorId: "admin-1" }).reason, /自分が作成した/);
	assert.equal(canApprove(undefined, post).ok, false);
});
