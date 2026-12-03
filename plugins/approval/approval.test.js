import assert from "node:assert/strict";
import test from "node:test";

import { ADMIN, canApprove, policyDecision, versionKey } from "./index.js";

const EDITOR = 40;
const post = { id: "p1", authorId: "editor-1", draftRevisionId: "rev-2", version: 7 };
const event = (overrides = {}) => ({
	collection: "posts",
	content: post,
	origin: { source: "api" },
	actor: { id: "editor-1", role: EDITOR, source: "api" },
	...overrides,
});
const approvalBy = (approverId, item = post) => ({ versionKey: versionKey(item), approverId });

test("a non-Admin cannot publish a post without approval", () => {
	assert.match(policyDecision(event(), null), /Admin の承認が必要/);
});

test("an approval of the current version by another Admin lets the post through", () => {
	assert.equal(policyDecision(event(), approvalBy("admin-1")), undefined);
});

test("saving after approval needs a new approval", () => {
	const saved = { ...post, version: 8 };
	assert.match(policyDecision(event({ content: saved }), approvalBy("admin-1")), /承認し直して/);
	const newDraft = { ...post, draftRevisionId: "rev-3" };
	assert.match(policyDecision(event({ content: newDraft }), approvalBy("admin-1")), /承認し直して/);
});

test("an approval recorded by the author does not count", () => {
	const ownPost = { ...post, authorId: "admin-1" };
	assert.ok(policyDecision(event({ content: ownPost }), approvalBy("admin-1", ownPost)));
});

test("Admins may publish without approval, and the scheduler is not checked again", () => {
	assert.equal(policyDecision(event({ actor: { id: "admin-1", role: ADMIN, source: "api" } }), null), undefined);
	assert.equal(policyDecision(event({ origin: { source: "scheduler" }, actor: undefined }), null), undefined);
});

test("pages and requests without a human actor are handled as specified", () => {
	assert.equal(policyDecision(event({ collection: "pages" }), null), undefined);
	// Plugin or system publishes have no actor and are not Admin: they need approval.
	assert.ok(policyDecision(event({ origin: { source: "system" }, actor: undefined }), null));
});

test("only an Admin who is not the author can approve", () => {
	assert.equal(canApprove({ id: "admin-1", role: ADMIN }, post).ok, true);
	assert.match(canApprove({ id: "editor-2", role: EDITOR }, post).reason, /Admin だけ/);
	assert.match(canApprove({ id: "admin-1", role: ADMIN }, { ...post, authorId: "admin-1" }).reason, /自分が作成した/);
	assert.equal(canApprove(undefined, post).ok, false);
});
