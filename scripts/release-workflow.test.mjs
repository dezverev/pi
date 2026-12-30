import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

function workflow(name) {
	return parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
}

const ci = workflow("ci");
const release = workflow("build-binaries");
const { resolve, build } = release.jobs;
const smoke = release.jobs["smoke-test-binaries"];
const stage = release.jobs["stage-github-release"];
const publish = release.jobs["publish-github-release"];
const cleanup = release.jobs["cleanup-draft-github-release"];
const archives = [
	"pi-darwin-arm64.tar.gz",
	"pi-darwin-x64.tar.gz",
	"pi-linux-x64.tar.gz",
	"pi-linux-arm64.tar.gz",
	"pi-windows-x64.zip",
	"pi-windows-arm64.zip",
];
const assets = [...archives, "SHA256SUMS"];
const binaries = "packages/coding-agent/binaries";
const step = (job, name) => job.steps.find((item) => item.name === name).run;
const checkout = (job) => job.steps.find((item) => item.uses?.startsWith("actions/checkout@"));

test("main and PR CI are reusable with a single release SHA and pinned offline builds", () => {
	assert.deepEqual(ci.on.push, { branches: ["main"] });
	assert.deepEqual(ci.on.pull_request, { branches: ["main"] });
	assert.deepEqual(ci.on.workflow_call.inputs.source_sha, { type: "string", required: false });
	assert.deepEqual(Object.keys(ci.jobs), ["build-check", "test", "mcp-conformance"]);
	for (const job of Object.values(ci.jobs)) {
		assert.equal(checkout(job).with.ref, "${{ inputs.source_sha || github.sha }}");
	}
	for (const job of [ci.jobs["build-check"], ci.jobs.test]) {
		assert.equal(step(job, "Build").trim(), "node scripts/hydrate-pinned-model-catalog.mjs\nnpm run build:offline");
	}
	assert.doesNotMatch(
		JSON.stringify([ci, release]),
		/preview|publish-npm|install-lock|source-archive|announce|earendil-works/,
	);
	for (const job of [...Object.values(ci.jobs), ...Object.values(release.jobs)]) {
		for (const action of job.steps ?? []) {
			if (action.uses) assert.match(action.uses, /@[0-9a-f]{40}$/);
		}
	}
});

test("only successful same-commit CI, build and platform smokes can stage a draft", () => {
	assert.equal(
		checkout(resolve).with.ref,
		"${{ inputs.source_ref || steps.tag.outputs.sha }}",
	);
	assert.equal(resolve.steps.find(({ id }) => id === "source").env.EXPECTED_SHA,
		"${{ github.event_name == 'push' && github.sha || inputs.source_ref || steps.tag.outputs.sha }}");
	for (const job of [stage, publish]) assert.equal(job.steps.at(-1).env.TAG_SHA, "${{ needs.resolve.outputs.tag_sha }}");
	assert.equal(resolve.outputs.sha, "${{ steps.source.outputs.sha }}");
	assert.deepEqual(Object.values(release.jobs).filter((job) => job.uses), [release.jobs.ci]);
	assert.equal(release.jobs.ci.uses, "./.github/workflows/ci.yml");
	assert.equal(release.jobs.ci.needs, "resolve");
	assert.equal(build.needs, "resolve");
	assert.deepEqual(smoke.needs, ["resolve", "build"]);
	assert.equal(release.jobs.ci.with.source_sha, "${{ needs.resolve.outputs.sha }}");
	for (const job of [build, smoke]) assert.equal(checkout(job).with.ref, release.jobs.ci.with.source_sha);
	for (const job of [resolve, release.jobs.ci, build, smoke]) assert.equal(job.permissions.contents, "read");
	assert.match(
		step(build, "Build standalone binaries with pinned model data"),
		/hydrate-pinned-model-catalog\.mjs\n\.\/scripts\/build-binaries\.sh --offline-model-data/,
	);
	assert.deepEqual(smoke.strategy.matrix.runner, ["ubuntu-latest", "macos-latest", "windows-latest"]);
	assert.match(step(smoke, "Smoke-test binary"), /--help[\s\S]*--version[\s\S]*smoke-test-codemode-binary/);
	assert.match(
		step(smoke, "Check and test Windows installer"),
		/powershell\.exe .*test-windows-installer[\s\S]*pwsh .*test-windows-installer/,
	);
	assert.deepEqual(stage.needs, ["resolve", "ci", "build", "smoke-test-binaries"]);
	assert.deepEqual(publish.needs, ["resolve", "stage-github-release"]);
	for (const job of [stage, publish, cleanup]) {
		assert.equal(checkout(job), undefined);
		assert.equal(job.permissions.contents, "write");
		assert.doesNotMatch(JSON.stringify(job.steps), /scripts\//);
	}
	for (const job of [stage, publish, smoke, build, release.jobs.ci]) {
		assert.equal(job.if, undefined);
		assert.equal(job["continue-on-error"], undefined);
	}
	assert.match(cleanup.if, /always\(\).*draft_id != ''.*publish-github-release.result != 'success'/);
});

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "release-workflow-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	function write(path, contents) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), contents);
	}
	function run(script, { fails = false, ...env } = {}) {
		const fallback = process.platform === "darwin" ? "command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 \"$@\"; }\n" : "";
		const result = spawnSync("bash", ["-ec", fallback + script], {
			cwd: root,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH,
				ARCHIVES: release.env.ARCHIVES,
				RELEASE_TAG: "v1.2.3",
				GITHUB_REPOSITORY: "test/repo",
				GITHUB_OUTPUT: join(root, "output"),
				...env,
			},
		});
		assert.ifError(result.error);
		assert.equal(result.status === 0, !fails, `${script}\n${result.stderr}`);
		return result.stdout;
	}
	return { root, write, run };
}

test("rejects malformed tags, mismatched package versions and missing or incorrect native prebuilds", (t) => {
	const { run, write, root } = fixture(t);
	const sha = "a".repeat(40);
	const tag = `gh() { echo ${sha}; }\n${step(resolve, "Validate release tag")}`;
	run(tag, { RECOVERY_SHA: "" });
	run(tag, { RECOVERY_SHA: sha });
	for (const ref of ["main", "v1.2.3", "abc123"]) run(tag, { RECOVERY_SHA: ref, fails: true });
	for (const invalid of ["1.2.3", "v1.2", "v1.2.3-rc1", "v1x2x3"]) run(tag, { RELEASE_TAG: invalid, RECOVERY_SHA: "", fails: true });
	write("packages/coding-agent/package.json", JSON.stringify({ version: "1.2.3" }));
	const version = `git() { echo ${"a".repeat(40)}; }\n${step(resolve, "Verify release version and record commit")}`;
	run(version, { EXPECTED_SHA: sha, RELEASE_TAG: "v1.2.4", fails: true });
	run(version, { EXPECTED_SHA: "b".repeat(40), fails: true });
	run(version, { EXPECTED_SHA: sha });
	assert.equal(readFileSync(join(root, "output"), "utf8"), `sha=${sha}\n`.repeat(3));
	const verify = step(build, "Verify native helpers in extracted binaries");
	const helpers = [];
	for (const arch of ["arm64", "x64"]) {
		for (const os of ["darwin", "linux", "win32"]) {
			const file = os === "linux" ? "linux-platform-x11.node" : `${os}-platform.node`;
			const path = `native/${os}/prebuilds/${os}-${arch}/${file}`;
			const target = `${binaries}/${os === "win32" ? "windows" : os}-${arch}/${path}`;
			write(`packages/tui/${path}`, path);
			write(target, path);
			helpers.push({ target, path });
		}
	}
	run(verify);
	for (const { target, path } of helpers) {
		rmSync(join(root, target));
		run(verify, { fails: true });
		write(target, "wrong architecture");
		run(verify, { fails: true });
		write(target, path);
	}
});

test("standalone smoke compares the executable version with the release tag", (t) => {
	const { run } = fixture(t);
	const script = `zzpi() { if [[ "$1" == --version ]]; then echo "$VERSION"; fi; return 0; }\nnode() { :; }\n${step(smoke, "Smoke-test binary").replaceAll("${{ steps.binary.outputs.binary }}", "zzpi")}`;
	run(script, { VERSION: "1.2.3\r" });
	run(script, { VERSION: "0.0.0", fails: true });
});

test("prepare and validate exact standalone payload, rejecting incomplete and altered files", (t) => {
	const { root, write, run } = fixture(t);
	const prepare = step(build, "Prepare GitHub release payload");
	const validate = step(stage, "Validate GitHub release payload");
	const payload = join(root, "release-assets");
	mkdirSync(join(root, "scripts"));
	copyFileSync(new URL("release-notes.mjs", import.meta.url), join(root, "scripts/release-notes.mjs"));
	write("packages/coding-agent/CHANGELOG.md", "## [1.2.3]\n\nRelease body\n");
	write(`${binaries}/extra.tar.gz`, "not for release");
	for (const asset of archives.slice(1)) write(`${binaries}/${asset}`, asset);
	run(prepare, { fails: true });
	rmSync(payload, { recursive: true });
	write(`${binaries}/${archives[0]}`, archives[0]);
	run(prepare);
	assert.deepEqual(readdirSync(payload).sort(), [...assets, "RELEASE_NOTES.md"].sort());
	const manifest = archives.map((name) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`).join("");
	assert.equal(readFileSync(join(payload, "SHA256SUMS"), "utf8"), manifest);
	run(validate);
	for (const invalid of ["", manifest.slice(0, -1), manifest.repeat(2), manifest.replace(archives[0], "../other")]) {
		write("release-assets/SHA256SUMS", invalid);
		run(validate, { fails: true });
	}
	write("release-assets/SHA256SUMS", manifest);
	write("release-assets/.extra", "unlisted");
	run(validate, { fails: true });
	rmSync(join(payload, ".extra"));
	write(`release-assets/${archives[0]}`, "tampered");
	run(validate, { fails: true });
	write(`release-assets/${archives[0]}`, archives[0]);
	rmSync(join(payload, "RELEASE_NOTES.md"));
	run(validate, { fails: true });
});

test("only create and publish the expected draft; cleanup never deletes a public release", (t) => {
	const { root, run } = fixture(t);
	mkdirSync(join(root, "release-assets"));
	const mock = `gh() {
		case "$1 $2" in
			'api --paginate') echo "$EXISTING" ;;
			'api repos/test/repo/commits/refs/tags/v1.2.3') echo "$CURRENT_SHA" ;;
			'api repos/test/repo/releases') echo "$CREATED" ;;
			'api repos/test/repo/releases/123') echo "$VIEW" ;;
			'api --method') echo "$*" ;;
			*) exit 1 ;;
		esac
	}
	curl() {
		url="\${!#}"
		[[ "$url" == https://uploads.github.com/repos/test/repo/releases/123/assets?name=* ]] || exit 1
		echo "\${url##*=}" >> uploads
		jq -n --arg name "\${url##*=}" '{name:$name, state:"uploaded"}'
	}\n`;
	const create = mock + step(stage, "Create draft GitHub Release and upload assets");
	const edit = mock + step(publish, "Publish staged GitHub Release");
	const remove = mock + step(cleanup, "Delete draft GitHub Release after failure");
	const draft = { draft: true, tag_name: "v1.2.3", id: 123, assets: assets.map((name) => ({ name, state: "uploaded" })) };
	const env = { GH_REPO: "test/repo", GH_TOKEN: "fixture", EXISTING: "[]", VIEW: JSON.stringify(draft), DRAFT_ID: "123",
		CREATED: "123", CURRENT_SHA: "a".repeat(40), TAG_SHA: "a".repeat(40) };
	for (const response of ["", "{}", JSON.stringify([draft]), `[]\n${JSON.stringify([{ ...draft, draft: false }])}`]) {
		run(create, { ...env, EXISTING: response, fails: true });
	}
	run(create, { ...env, CREATED: "", fails: true });
	for (const script of [create, edit]) run(script, { ...env, CURRENT_SHA: "b".repeat(40), fails: true });
	run(create, env);
	assert.equal(readFileSync(join(root, "output"), "utf8"), "draft_id=123\n");
	assert.deepEqual(readFileSync(join(root, "release-assets/uploads"), "utf8").trim().split("\n"), assets);
	assert.match(run(edit, env), /PATCH repos\/test\/repo\/releases\/123 -F draft=false/);
	for (const changed of [{ draft: false }, { id: 456 }, { tag_name: "v1.2.4" }]) {
		const replacement = { ...env, VIEW: JSON.stringify({ ...draft, ...changed }) };
		assert.doesNotMatch(run(edit, { ...replacement, fails: true }), /PATCH/);
		assert.doesNotMatch(run(remove, replacement), /DELETE/);
	}
	for (const invalid of ["", "{}", JSON.stringify({ ...draft, assets: [] })]) {
		assert.doesNotMatch(run(edit, { ...env, VIEW: invalid, fails: true }), /PATCH/);
	}
	assert.match(run(remove, env), /DELETE repos\/test\/repo\/releases\/123/);
});
