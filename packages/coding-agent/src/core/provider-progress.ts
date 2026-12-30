import { createHash } from "node:crypto";

const serverResults = new Set([
	"web_search_tool_result",
	"web_fetch_tool_result",
	"code_execution_tool_result",
	"bash_code_execution_tool_result",
	"text_editor_code_execution_tool_result",
	"tool_search_tool_result",
	"advisor_tool_result",
]);

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
	return typeof value === "string" && value.length <= 256 && /^\S+$/.test(value);
}

function fragment(value: unknown): string | undefined {
	if (typeof value !== "string" || !/\S/.test(value)) return undefined;
	return createHash("sha256").update(value).digest("hex");
}

/** Wire activity not exposed by the normalized assistant stream. Ignore sequence numbers and timestamps. */
function transition(event: unknown): string | undefined {
	if (!record(event) || typeof event.type !== "string") return;
	const { type, item, item_id: id, content_block: block, delta } = event;
	if (type === "content_block_start" && record(block)) {
		if (block.type === "server_tool_use" && identifier(block.id) && identifier(block.name)) return `use:${block.id}`;
		if (typeof block.type === "string" && serverResults.has(block.type) && identifier(block.tool_use_id))
			return `result:${block.tool_use_id}`;
		return;
	}
	if (type === "content_block_delta" && record(delta) && delta.type === "signature_delta") {
		if (typeof event.index !== "number" || !Number.isSafeInteger(event.index) || event.index < 0) return;
		const digest = fragment(delta.signature);
		return digest && `signature:${event.index}:${digest}`;
	}
	if (type === "response.code_interpreter_call_code.delta" && identifier(id)) {
		const digest = fragment(delta);
		return digest && `code:${id}:${digest}`;
	}
	if (type === "response.output_item.added" || type === "response.output_item.done") {
		if (!record(item) || !identifier(item.id)) return;
		if (
			item.type !== "web_search_call" &&
			item.type !== "file_search_call" &&
			item.type !== "code_interpreter_call"
		) {
			return;
		}
		const status = type === "response.output_item.added" ? "in_progress" : "completed";
		if (item.status !== undefined && item.status !== status) return;
		return `${item.type}:${status}:${item.id}`;
	}
	if (!identifier(id)) return;
	const status =
		/^response\.((?:web|file)_search_call)\.(in_progress|searching|completed)$/.exec(type) ??
		/^response\.(code_interpreter_call)\.(in_progress|interpreting|completed)$/.exec(type);
	if (status) return `${status[1]}:${status[2]}:${id}`;
}

/** Keep only bounded transition keys, never wire events, tool results, code or signatures. */
export class ProviderProgress {
	private readonly seen = new Set<string>();

	observe(event: unknown): boolean {
		if (this.seen.size >= 4096) return false;
		const key = transition(event);
		if (!key || this.seen.has(key)) return false;
		this.seen.add(key);
		return true;
	}
}
