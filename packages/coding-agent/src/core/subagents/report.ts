const TRUNCATION = "\n[… report truncated …]\n";

export function limitReport(text: string, limit: number): string {
	if (text.length <= limit) return text;
	if (limit <= TRUNCATION.length) return text.slice(0, limit);
	const head = Math.ceil((limit - TRUNCATION.length) / 2);
	const tail = limit - TRUNCATION.length - head;
	return `${text.slice(0, head)}${TRUNCATION}${text.slice(text.length - tail)}`;
}

export const MAX_VETTING_LENS_CHARS = 100_000;

export function formatVettingReport(
	lenses: ReadonlyArray<{ label: string; status: string; text: string }>,
	maxReportChars = MAX_VETTING_LENS_CHARS,
): string {
	const prefix =
		"# Vetting agents report\n\nCheck Blockers and Major findings in every lens. A single well-supported finding can require changes.\n\n";
	const limit = Math.min(maxReportChars, MAX_VETTING_LENS_CHARS);
	return (
		prefix +
		lenses
			.map(({ label, status, text }) => `## ${label} (${status})\n\n${limitVettingLens(text, limit)}\n\n`)
			.join("")
	);
}

function limitVettingLens(text: string, limit: number): string {
	if (text.length <= limit) return text;
	if (limit <= TRUNCATION.length) return limitReport(text, limit);
	const sections = text.split(/\n(?=#{2,3} +\S)/u);
	const critical = (section: string) => /^#{2,3} +(?:verdict|blockers?|major findings?)\b/iu.test(section);
	const priority = sections.filter(critical).join("\n");
	if (!priority) return limitReport(text, limit);
	if (priority.length > limit - TRUNCATION.length) return limitReport(priority, limit);
	const secondary = sections.filter((section) => !critical(section)).join("\n");
	return priority + TRUNCATION + secondary.slice(0, limit - priority.length - TRUNCATION.length);
}
