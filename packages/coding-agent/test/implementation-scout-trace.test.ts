import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import { ledgerOnlyTrace, scoutTrace } from "../src/core/subagents/activity.ts";

const native = () => true;
const ledger = { path: "ledger.md", absolute: "/project/ledger.md" };
const implementation = () => ledgerOnlyTrace("/project", ledger, native);

function issue(id: string, name: string): AgentSessionEvent {
	return {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }] },
	} as AgentSessionEvent;
}

function start(toolCallId: string, toolName: string, parentToolCallId?: string) {
	return {
		type: "tool_execution_start",
		toolCallId,
		toolName,
		parentToolCallId,
		args: { path: ledger.path },
	} as const;
}

function end(toolCallId: string, toolName: string, parentToolCallId?: string) {
	return {
		type: "tool_execution_end",
		toolCallId,
		toolName,
		parentToolCallId,
		isError: false,
		durationMs: 0,
		result: { content: [{ type: "text", text: "Verified scout" }], details: { verified: true } },
	} as const;
}

function direct(name: string, id = name): AgentSessionEvent[] {
	return [issue(id, name), start(id, name), end(id, name)];
}

const batch = [issue("b", "codemode"), start("b", "codemode")];
const finish = end("b", "codemode");
const nested = start("b/1", "read", "b");
const done = end("b/1", "read", "b");
const complete = [...batch, nested, done, finish];

function verified(events: AgentSessionEvent[], trace = scoutTrace(native, native)) {
	events.forEach(trace.record);
	return trace.verified();
}

describe("private scout trace", () => {
	it("accepts direct native reads and parallel reads under a default batch", () => {
		const trace = scoutTrace((name) => ["read", "grep", "ls", "find"].includes(name), native);
		expect(
			verified(
				["read", "grep", "ls", "find"].flatMap((name) => direct(name)),
				trace,
			),
		).toBe(true);
		expect(verified([...batch, nested, start("b/2", "ls", "b"), end("b/2", "ls", "b"), done, finish], trace)).toBe(
			true,
		);
	});

	it.each(["edit", "write", "bash", "readsubagent", "debuggersubagent", "custom_agent", "unknown"])(
		"rejects direct and batched %s even alongside reads",
		(name) => {
			expect(verified([...direct("read"), ...direct(name)])).toBe(false);
			expect(verified([...batch, nested, done, start("x", name, "b"), end("x", name, "b"), finish])).toBe(false);
		},
	);

	it("requires independent native read and default executor checks throughout execution", () => {
		expect(
			verified(
				complete,
				scoutTrace(native, () => false),
			),
		).toBe(false);
		expect(
			verified(
				complete,
				scoutTrace(() => false, native),
			),
		).toBe(false);
		expect(
			verified(
				direct("read"),
				scoutTrace(() => false, native),
			),
		).toBe(false);
		let trusted = true;
		const trace = scoutTrace(native, () => trusted);
		[...batch, nested, done].forEach(trace.record);
		trusted = false;
		expect(verified([finish], trace)).toBe(false);
	});

	const malformed: Record<string, AgentSessionEvent[]> = {
		empty: [],
		unissued: [start("r", "read"), end("r", "read")],
		blank: direct("read", " "),
		duplicate: [...direct("read"), ...direct("read")],
		missing: [...direct("read"), issue("x", "ls")],
		reversed: [issue("r", "read"), end("r", "read"), start("r", "read")],
		mismatch: [issue("r", "read"), start("r", "ls"), end("r", "ls")],
		noReads: [...batch, finish],
		orphan: [nested, done],
		indirect: [issue("b", "read"), start("b", "read"), nested, done, end("b", "read")],
		deeper: [...batch, nested, start("x", "ls", "b/1"), end("x", "ls", "b/1"), done, finish],
		repeatStart: [...batch, nested, nested, done, finish],
		repeatEnd: [...batch, nested, done, done, finish],
		collision: [issue("b/1", "read"), ...complete],
		incomplete: [...batch, nested, finish],
		late: [...batch, nested, finish, done],
		wrongParent: [...batch, nested, { ...done, parentToolCallId: "other" }, finish],
		lostParent: [...batch, nested, end("b/1", "read"), finish],
		failed: [...batch, nested, { ...done, isError: true }, finish],
		skipped: [...batch, nested, { ...done, durationMs: undefined }, finish],
		invalidDuration: [...batch, nested, { ...done, durationMs: -1 }, finish],
		failedBatch: [...batch, nested, done, { ...finish, isError: true }],
	};
	it.each(Object.entries(malformed))("rejects %s", (_, events) => {
		expect(verified(events)).toBe(false);
	});
});

describe("private implementation trace", () => {
	const begin = [issue("s", "readsubagent"), start("s", "readsubagent")];
	const stop = end("s", "readsubagent");
	const write = direct("write");

	it("requires a successful ledger mutation and rejects other effects", () => {
		expect(verified([...direct("ls"), ...write, ...direct("edit")], implementation())).toBe(true);
		expect(verified(direct("ls"), implementation())).toBe(false);
		for (const extra of [complete, direct("bash"), direct("unknown"), direct("readsubagent")]) {
			expect(verified([...write, ...extra], implementation())).toBe(false);
		}
		const edit = start("e", "edit");
		const finishEdit = end("e", "edit");
		const issued = [...write, issue("e", "edit")];
		expect(verified([...issued, { ...edit, args: { path: "elsewhere" } }, finishEdit], implementation())).toBe(false);
		expect(verified([...issued, edit, { ...finishEdit, isError: true }], implementation())).toBe(false);
		expect(verified([...issued, edit, { ...finishEdit, durationMs: undefined }], implementation())).toBe(false);
	});

	it("requires separate host proof for every live invocation, not output or details", () => {
		const trace = implementation();
		begin.forEach(trace.record);
		expect(trace.attestScout("s", randomUUID())).toBe(true);
		expect(verified([stop], trace)).toBe(false);
		expect(verified(write, trace)).toBe(true);
		expect(verified(direct("readsubagent", "second"), trace)).toBe(false);
	});

	it("accepts distinct children but never reuses a child UUID", () => {
		for (const reuse of [false, true]) {
			const trace = implementation();
			const child = randomUUID();
			[...write, ...begin].forEach(trace.record);
			expect(trace.attestScout("s", child)).toBe(true);
			[stop, issue("t", "readsubagent"), start("t", "readsubagent")].forEach(trace.record);
			expect(trace.attestScout("t", reuse ? child : randomUUID())).toBe(!reuse);
			expect(verified([end("t", "readsubagent")], trace)).toBe(!reuse);
		}
	});

	it.each(["early", "late", "wrong", "duplicate", "invalid", "overridden", "failed"])("rejects %s proof", (mode) => {
		const trace = ledgerOnlyTrace("/project", ledger, (name) => mode !== "overridden" || name !== "readsubagent");
		write.forEach(trace.record);
		if (mode === "early") trace.attestScout("s", randomUUID());
		begin.forEach(trace.record);
		if (mode === "wrong") trace.attestScout("other", randomUUID());
		if (mode === "duplicate") trace.attestScout("s", randomUUID());
		if (mode !== "late") trace.attestScout("s", mode === "invalid" ? "not-a-child" : randomUUID());
		trace.record({ ...stop, isError: mode === "failed" });
		if (mode === "late") trace.attestScout("s", randomUUID());
		expect(trace.verified()).toBe(false);
	});
});
