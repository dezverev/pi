const TRUNCATION = "\n[… report truncated …]\n";

export function limitReport(text: string, limit: number): string {
	if (text.length <= limit) return text;
	if (limit <= TRUNCATION.length) return text.slice(0, limit);
	const head = Math.ceil((limit - TRUNCATION.length) / 2);
	const tail = limit - TRUNCATION.length - head;
	return `${text.slice(0, head)}${TRUNCATION}${text.slice(text.length - tail)}`;
}

export function formatVettingReport(
	lenses: ReadonlyArray<{ label: string; status: string; text: string }>,
	limit: number,
): string {
	const prefix =
		"# Vetting agents report\n\nCheck Blockers and Major findings in each lens. Repeated findings are stronger evidence.\n\n";
	const headers = lenses.map((lens) => `## ${lens.label} (${lens.status})\n\n`);
	const fixed = prefix.length + headers.reduce((sum, header) => sum + header.length + 2, 0);
	if (fixed >= limit) return limitReport(prefix + headers.join("\n"), limit);

	// Redistribute room left by shorter lenses before clipping any longer one.
	const budgets = lenses.map(() => 0);
	let remaining = limit - fixed;
	const byLength = lenses.map((_, index) => index).sort((a, b) => lenses[a].text.length - lenses[b].text.length);
	for (const [position, index] of byLength.entries()) {
		const share = Math.floor(remaining / (lenses.length - position));
		budgets[index] = Math.min(share, 32_767, lenses[index].text.length);
		remaining -= budgets[index];
	}
	return (
		prefix +
		lenses.map((lens, index) => `${headers[index]}${limitVettingLens(lens.text, budgets[index])}\n\n`).join("")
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
