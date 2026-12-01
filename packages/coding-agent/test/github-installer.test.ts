import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const HERE = resolve(import.meta.dirname, "../../..");
const roots: string[] = [];

afterEach(() => {
	while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("GitHub zzpi installer", () => {
	test("installs and updates a checksum-verified standalone release", () => {
		const dir = mkdtempSync(join(tmpdir(), "zzpi-installer-"));
		roots.push(dir);
		const release = join(dir, "release");
		const packageRoot = join(release, "pi");
		const base = join(dir, "repository");
		mkdirSync(packageRoot, { recursive: true });
		mkdirSync(base, { recursive: true });
		writeFileSync(join(packageRoot, "zzpi"), '#!/bin/sh\necho "$ZZPI_INSTALL_ROOT:$@"\n');
		chmodSync(join(packageRoot, "zzpi"), 0o755);
		writeFileSync(join(packageRoot, "asset.txt"), "release asset");
		const archive = `pi-${process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}.tar.gz`;
		const built = join(release, archive);
		const pack = spawnSync("tar", ["-czf", built, "pi"], { cwd: release });
		expect(pack.status, pack.stderr.toString()).toBe(0);
		const bytes = readFileSync(built);
		const hash = createHash("sha256").update(bytes).digest("hex");
		mkdirSync(join(base, "download", "v9.8.7"), { recursive: true });
		writeFileSync(join(base, "download", "v9.8.7", archive), bytes);
		writeFileSync(join(base, "download", "v9.8.7", "SHA256SUMS"), `${hash}  ${archive}\n`);
		const root = join(dir, "share", "zzpi");
		const bin = join(dir, "bin");
		const run = spawnSync("sh", [join(HERE, "install.sh")], {
			env: {
				...process.env,
				ZZPI_RELEASE_BASE: `file://${base}`,
				ZZPI_RELEASE_VERSION: "9.8.7",
				ZZPI_INSTALL_ROOT: root,
				ZZPI_INSTALL_BIN_DIR: bin,
				HOME: dir,
				PATH: process.env.PATH,
			},
			encoding: "utf8",
		});
		expect(run.status, run.stderr).toBe(0);
		expect(readFileSync(join(root, "current-version"), "utf8")).toBe("9.8.7\n");
		expect(readFileSync(join(root, "versions", "9.8.7", "asset.txt"), "utf8")).toBe("release asset");
		const smoke = spawnSync(join(bin, "zzpi"), ["--version"], {
			env: { ...process.env, HOME: dir },
			encoding: "utf8",
		});
		expect(smoke.status, smoke.stderr).toBe(0);
		expect(smoke.stdout).toBe(`${root}:--version\n`);
		writeFileSync(
			join(base, "download", "v9.8.7", archive),
			Buffer.concat([readFileSync(built), Buffer.from("changed")]),
		);
		const bad = spawnSync("sh", [join(HERE, "install.sh")], {
			env: {
				...process.env,
				ZZPI_RELEASE_BASE: `file://${base}`,
				ZZPI_RELEASE_VERSION: "9.8.7",
				ZZPI_INSTALL_ROOT: root,
				ZZPI_INSTALL_BIN_DIR: bin,
				HOME: dir,
				PATH: process.env.PATH,
			},
			encoding: "utf8",
		});
		expect(bad.status).not.toBe(0);
		expect(bad.stderr).toContain("Checksum mismatch");
	});
});
