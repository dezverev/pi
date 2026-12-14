import { CST, isMap, isScalar, isSeq, Lexer, parseDocument } from "yaml";

export type CustomAgentTool = "read" | "grep" | "find" | "ls";

export interface CustomAgentDefinition {
	readonly name: string;
	readonly description: string;
	readonly body: string;
	readonly tools: readonly CustomAgentTool[];
	readonly model: "inherit";
	readonly thinking: "inherit";
	readonly context: "explicit";
}

function invalid(): never {
	throw new Error("Invalid custom agent definition");
}

function literal(node: unknown): string {
	if (!isScalar(node) || node.tag !== undefined || node.anchor !== undefined || typeof node.value !== "string") {
		return invalid();
	}
	return node.value;
}

function parseTools(node: unknown): readonly CustomAgentTool[] {
	if (!isSeq(node) || node.anchor !== undefined || node.tag !== undefined) return invalid();
	const tools: CustomAgentTool[] = [];
	for (const item of node.items) {
		const tool = literal(item);
		if (tool !== "read" && tool !== "grep" && tool !== "find" && tool !== "ls") return invalid();
		if (tools.includes(tool)) return invalid();
		tools.push(tool);
	}
	return tools;
}

function parse(filename: string, bytes: Uint8Array): CustomAgentDefinition {
	if (bytes.byteLength > 32 * 1024 || filename.length > 51 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.md$/.test(filename)) {
		return invalid();
	}
	// Device basenames are unsafe even with an extension on Windows.
	if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\.md$/.test(filename)) return invalid();
	const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
	if (!text.startsWith("---\n") || text.includes("\r")) return invalid();
	const close = text.indexOf("\n---\n", 4);
	if (close < 0) return invalid();
	const header = text.slice(4, close);
	const body = text.slice(close + 5);
	if (!body.trim() || body.length > 16_000 || text.includes("\0")) return invalid();

	// yaml's debug modes print tokens before validation. Do not parse or modify process-wide settings.
	if (process.env.LOG_STREAM || process.env.LOG_TOKENS) return invalid();
	// Six fields and four tools need few tokens. Bound work before YAML duplicate-key checks
	// and reject multiline flow scalars before potentially quadratic whitespace folding.
	let tokens = 0;
	let plain = false;
	for (const token of new Lexer().lex(header)) {
		const kind = plain ? "scalar" : CST.tokenType(token);
		plain = token === CST.SCALAR;
		if (kind === "space" || kind === "newline" || kind === "comment") continue;
		if (++tokens > 96 || kind === "tag" || kind === "doc-start" || kind === "doc-end" || kind === "byte-order-mark")
			return invalid();
		if (token.includes("\n") && kind !== "block-scalar-header") return invalid();
	}

	// Inspect nodes directly: never materialize aliases, merges or arbitrary object keys.
	const doc = parseDocument(header, {
		strict: true,
		uniqueKeys: true,
		resolveKnownTags: false,
		merge: false,
		prettyErrors: false,
	});
	const root = doc.contents;
	if (
		doc.errors.length ||
		doc.warnings.length ||
		!isMap(root) ||
		root.anchor !== undefined ||
		root.tag !== undefined
	) {
		return invalid();
	}
	let name: string | undefined;
	let description: string | undefined;
	let tools: readonly CustomAgentTool[] = ["read"];
	for (const { key, value } of root.items) {
		switch (literal(key)) {
			case "name":
				name = literal(value);
				break;
			case "description": {
				const raw = literal(value);
				if (raw.length > 240 || /[\r\n\u0085\u2028\u2029\uD800-\uDFFF]/u.test(raw)) return invalid();
				description = raw.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
				break;
			}
			case "tools":
				tools = parseTools(value);
				break;
			case "model":
			case "thinking":
				if (literal(value) !== "inherit") return invalid();
				break;
			case "context":
				if (literal(value) !== "explicit") return invalid();
				break;
			default:
				return invalid();
		}
	}
	if (!name || `${name}.md` !== filename || !description) return invalid();
	return Object.freeze({
		name,
		description,
		body,
		tools: Object.freeze(tools),
		model: "inherit",
		thinking: "inherit",
		context: "explicit",
	});
}

/** Parse one bounded file without loading resources or exposing parser diagnostics. */
export function parseCustomAgentDefinition(filename: string, bytes: Uint8Array): CustomAgentDefinition {
	try {
		return parse(filename, bytes);
	} catch {
		return invalid();
	}
}
