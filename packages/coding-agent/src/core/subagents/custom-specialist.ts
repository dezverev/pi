import type { AgentSession } from "../agent-session.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import type { admitCustomAgent, ChildEnvironment } from "./child.ts";
import { createCustomAgentTool, validateCustomAgent } from "./custom-agent.ts";
import type { CustomAgentGeneration } from "./custom-generation.ts";
import type { CustomIssue } from "./detached.ts";
import { SUBAGENT_NAMES } from "./names.ts";
import type { TaskContext } from "./task-manager.ts";

export interface CustomSpecialistHost {
	generation: CustomAgentGeneration;
	runtime: ModelRuntime;
	current(): { nativeCallable: Set<string>; blockImages: boolean } | undefined;
}

export type SpecialistDelegation = NonNullable<ReturnType<typeof specialistDelegation>>;

/** Private to one direct specialist. Neither the catalog nor the host enters its descendants. */
export function specialistDelegation(
	host: CustomSpecialistHost,
	environment: ChildEnvironment,
	context: TaskContext,
	session: () => AgentSession,
	signal: AbortSignal,
	admit: typeof admitCustomAgent,
	specialist: NonNullable<Parameters<typeof admitCustomAgent>[1]["specialist"]>,
) {
	const { generation, runtime } = host;
	const summaries = generation.summaries;
	if (!summaries.length || !host.current()?.nativeCallable.has("custom_agent")) return;
	const current = () => {
		signal.throwIfAborted();
		const root = host.current();
		if (!root?.nativeCallable.has("custom_agent") || generation.summaries !== summaries)
			throw new Error("Specialist custom agent authority withdrawn");
		return root;
	};
	const permissions = () => {
		const root = current();
		const local = session();
		const { nativeCallable, direct } = local.captureCustomAgentPermissions();
		return {
			direct: direct && nativeCallable.includes("custom_agent"),
			blockImages: root.blockImages || local.settingsManager.getBlockImages(),
			nativeCallable: nativeCallable.filter(
				(name) => root.nativeCallable.has(name) && !SUBAGENT_NAMES.some((specialist) => specialist === name),
			),
		};
	};
	return {
		generation,
		runtime,
		current,
		permissions,
		tool(consume: (id: string, args: object) => CustomIssue) {
			const tool = createCustomAgentTool(async () => {
				throw new Error("Custom agent requires admission");
			}, summaries);
			tool.execute = async (id, args, callSignal, onUpdate) => {
				validateCustomAgent(args);
				const issue = consume(id, args);
				const entry = generation.lookup(args.agent);
				if (!entry) throw new Error("Custom agent unavailable");
				const bind = admit(environment, {
					entry,
					runtime,
					specialist,
					parent: issue.route,
					allows: issue.allows,
					signal: entry.source === "project" ? generation.projectSignal : undefined,
					authority() {
						const live = permissions();
						const nativeCallable = new Set(
							live.nativeCallable.filter((name) => issue.permissions.nativeCallable.includes(name)),
						);
						return {
							enabled:
								nativeCallable.has(tool.name) &&
								(issue.call.name === "codemode" || live.direct) &&
								generation.lookup(entry.id) === entry,
							blockImages: live.blockImages,
							nativeCallable,
						};
					},
				});
				const result = await createCustomAgentTool(bind(context), summaries).execute(
					id,
					args,
					callSignal ? AbortSignal.any([signal, callSignal]) : signal,
					onUpdate,
				);
				bind.recheck();
				return result;
			};
			return tool;
		},
	};
}
