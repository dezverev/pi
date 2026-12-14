import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Static } from "typebox";
import { Value } from "typebox/value";
import type { CustomAgentGeneration } from "./custom-generation.ts";
import { type Assistant, type CustomIssue, type DetachedHooks, linkedTarget, type NativeTarget } from "./detached.ts";
import { advisoryReportSchema } from "./sidetask.ts";
import type { TaskRequest, TaskResult } from "./task-manager.ts";
import { visualOutput } from "./visual-result.ts";

export type ManualJob =
	| Readonly<{ agent: string; task: string; cargoGpu?: boolean; outputPath?: string; requireReadOnly?: boolean }>
	| Readonly<{ brief: string; captures: readonly string[]; references: readonly string[] }>;
export type ManualIssueFactory = (
	id: string,
	assignment: Readonly<{ agent: string; task: string }>,
) => { assistant: Assistant; issue: CustomIssue };

const advisory = advisoryReportSchema();
type Report = Static<typeof advisory> | Static<typeof visualOutput>;
type Evidence = { text: string; report?: Report };
export type ManualOutcome = Evidence & {
	id: string;
	state: TaskResult<Evidence>["state"] | "cancelled";
	reason?: string;
	durationMs: number;
};

function resources(job: ManualJob, generation: CustomAgentGeneration, base: TaskRequest<Evidence>["resources"]) {
	if (!("agent" in job)) return base;
	const entry = generation.lookup(job.agent);
	if (!entry) throw new Error("Custom agent unavailable");
	const { tools } = entry.definition;
	if (
		(job.outputPath !== undefined && !job.outputPath) ||
		((job.requireReadOnly || job.outputPath !== undefined) &&
			tools.some((name) => !["read", "grep", "find", "ls"].includes(name)))
	)
		throw new Error("Expected read-only job");
	return {
		cargoGpu: base?.cargoGpu || job.cargoGpu,
		writes:
			base?.writes === "workspace" || !job.outputPath ? base?.writes : [...(base?.writes ?? []), job.outputPath],
	};
}

export function prepareManualJob(
	targets: ReadonlyMap<string, NativeTarget>,
	generation: CustomAgentGeneration,
	job: ManualJob,
	runId: string,
	signal: AbortSignal,
	issue: ManualIssueFactory,
	hooks: DetachedHooks,
	callable: (role: string) => boolean,
) {
	const role = "agent" in job ? "custom_agent" : "visual-critic";
	const target = targets.get(role);
	if (!target || target.tool.name !== role || !callable(role)) throw new Error("Manual target unavailable");
	const keys =
		"agent" in job
			? ["agent", "task", "cargoGpu", "outputPath", "requireReadOnly"]
			: ["brief", "captures", "references"];
	if (Object.keys(job).some((key) => !keys.includes(key))) throw new Error("Invalid manual assignment");
	const id = randomUUID();
	const assignment = "agent" in job ? Object.freeze({ agent: job.agent, task: job.task }) : undefined;
	const auth = assignment && issue(id, assignment);
	const check = () => {
		if (!callable(role)) throw new Error("Manual target unavailable");
		if (!assignment) return;
		if (!auth) throw new Error("Missing manual authority");
		const { call, permissions } = auth.issue;
		if (
			!auth.issue.active() ||
			!permissions.direct ||
			!permissions.nativeCallable.includes(role) ||
			!isDeepStrictEqual(call, { type: "toolCall", id, name: role, arguments: assignment }) ||
			!isDeepStrictEqual(auth.assistant.content, [call])
		)
			throw new Error("Invalid manual custom authorization");
	};
	check();
	const { manager, request } = linkedTarget(
		target,
		assignment ?? job,
		auth?.assistant,
		runId,
		id,
		hooks,
		signal,
		auth?.issue,
		check,
	);
	return {
		manager,
		request: {
			...request,
			runId,
			goalId: undefined,
			resources: resources(job, generation, request.resources),
			recheck() {
				check();
				request.recheck();
			},
			async execute(context, token): Promise<TaskResult<Evidence>> {
				const { value, ...result } = await request.execute(context, token);
				const text = value?.content.map((block) => block.text).join("\n") ?? "";
				const report: unknown = value?.structuredContent;
				const schema = role === "custom_agent" ? advisory : visualOutput;
				const evidence = { text, report: Value.Check(schema, report) ? report : undefined };
				if (result.state !== "completed") return { ...result, value: evidence };
				if (!text.trim() || !evidence.report || value?.gates.status !== "completed")
					return { state: "failed", reason: "unverified_report", value: evidence };
				if ("status" in evidence.report) {
					if (evidence.report.status !== "completed" || evidence.report.unresolved.length)
						return { state: "blocked", reason: "custom_agent_unresolved", value: evidence };
				} else if (!evidence.report.blind || evidence.report.review.verdict !== "pass") {
					return { state: "blocked", reason: "visual_gate_failed", value: evidence };
				}
				return { state: "completed", value: evidence };
			},
		} satisfies TaskRequest<Evidence>,
	};
}
