export const VETTING_LENSES = [
	{
		label: "Research / grounding",
		focus: "Verify factual claims against supplied artifacts, current APIs, schemas, docs and executable evidence. Find unsupported assertions, stale references, invented capabilities, and test claims not grounded in the workspace.",
	},
	{
		label: "Feasibility against the live tree",
		focus: "Verify that design or implementation works against the actual repository. Check resolved paths, call paths, dependencies, wiring, migrations, error paths and executable verification. Flag environmental assumptions as gaps rather than claims.",
	},
	{
		label: "Consistency / severity",
		focus: "Compare goals, requirements, design, implementation, tests and acceptance criteria. Identify contradictions, missing behavior and invariants that do not hold. Calibrate severity and separate blockers, major findings, minor issues and open questions.",
	},
	{
		label: "Architecture / maintainability",
		focus: `Inspect the resulting design, not just changed lines. For plans, check proposed boundaries against the live tree. Trace one plausible extension through actual responsibilities, state ownership and dependency direction. Even on a clean review, name the extension and affected boundaries in the verdict, or explain why the exercise does not apply or what evidence is missing.

Check for monoliths and other code smells: mixed responsibilities, unnecessary coupling, cycles, hidden mutable state, leaking internals, duplicated policy and edits scattered across unrelated systems. Inspect the size and internal boundaries of affected files and functions. For a suspected monolith, cite distinct responsibilities and the dependencies that force them to change together. Size alone is not a finding. Do not demand speculative layers or cosmetic splits. Distinguish inherited debt from issues the target introduces or deepens.

In each finding's evidence, show the cost to change or test in isolation, propose the smallest behavior-preserving boundary or ownership fix and say how to verify it. Rate material obstacles to routine extension at least major even when tests pass.`,
	},
] as const;

export type Lens = (typeof VETTING_LENSES)[number]["label"];
