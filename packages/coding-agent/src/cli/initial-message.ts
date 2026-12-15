import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession } from "../core/agent-session.ts";
import type { Args } from "./args.ts";
import { processFileArguments } from "./file-processor.ts";

export interface InitialMessageInput {
	parsed: Args;
	fileText?: string;
	fileImages?: ImageContent[];
	stdinContent?: string;
}

export interface InitialMessageResult {
	initialMessage?: string;
	initialImages?: ImageContent[];
}

export async function prepareInitialMessage(
	session: Pick<AgentSession, "classifySubagentCommand">,
	parsed: Args,
	stdinContent?: string,
): Promise<InitialMessageResult | { error: string }> {
	// Only the first positional is prefixed. Check it before reading files or losing command identity.
	const first = parsed.messages[0];
	const command = first && session.classifySubagentCommand(first);
	if (
		command === "workflow" ||
		(stdinContent && session.classifySubagentCommand(stdinContent) === "workflow") ||
		(stdinContent && session.classifySubagentCommand(stdinContent + (first ?? "")) === "workflow")
	) {
		return { error: "Cannot run a workflow from startup input. Submit it directly." };
	}
	if (first && (stdinContent !== undefined || parsed.fileArgs.length > 0)) {
		if (command && command !== "subagents") {
			return { error: `Manual /${command} cannot be combined with piped stdin or @files.` };
		}
	}
	if (parsed.fileArgs.length === 0) return buildInitialMessage({ parsed, stdinContent });

	// AgentSession resizes these after extension hooks select the request model.
	const { text, images } = await processFileArguments(parsed.fileArgs, { autoResizeImages: false });
	return buildInitialMessage({ parsed, fileText: text, fileImages: images, stdinContent });
}

/**
 * Combine stdin content, @file text, and the first CLI message into a single
 * initial prompt for non-interactive mode.
 */
export function buildInitialMessage({
	parsed,
	fileText,
	fileImages,
	stdinContent,
}: InitialMessageInput): InitialMessageResult {
	const parts: string[] = [];
	if (stdinContent !== undefined) {
		parts.push(stdinContent);
	}
	if (fileText) {
		parts.push(fileText);
	}

	if (parsed.messages.length > 0) {
		parts.push(parsed.messages[0]);
		parsed.messages.shift();
	}

	return {
		initialMessage: parts.length > 0 ? parts.join("") : undefined,
		initialImages: fileImages && fileImages.length > 0 ? fileImages : undefined,
	};
}
