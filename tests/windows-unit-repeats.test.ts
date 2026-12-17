import { mkdirSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { expect, it } from "vitest";
import { directUnitReach, unitFiles } from "../scripts/unit-reach.ts";
import { pnpmRound } from "../scripts/unit-repeats.ts";
import { scratchDir } from "./helpers/scratchDirs";

// The Windows gate change listed edited tests but no unedited check-changed importers.
it("matches discovered tests to Git paths without counting an edited importer twice", () => {
  const root = process.cwd();
  const edited = "tests/check-changed-base.test.ts";
  const reader = "tests/check-changed-lint-count.test.ts";
  const files = unitFiles(root).filter((file) => file === edited || file === reader);
  expect(files).toEqual([edited, reader]);
  expect(directUnitReach([win32.join("scripts", "check-changed.ts"), edited], files, root)).toEqual(
    [reader],
  );
});

// Node cannot spawn the pnpm.cmd shim used by Windows package scripts.
it("keeps Vitest arguments separate when starting the Windows package manager", () => {
  const options = [
    "run",
    "--retry",
    "0",
    "--maxWorkers",
    "2",
    "--shard",
    "1/2",
    "tests/check-changed-lint-count.test.ts",
    "tests/check-changed-base.test.ts",
  ];
  const args = ["exec", "vitest", ...options];
  // A wide reader list can exceed cmd.exe's limit even when pnpm itself runs without a shim.
  const direct = [
    "exec",
    process.execPath,
    join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
    ...options,
  ];
  const script = String.raw`C:\Program Files\pnpm\bin\pnpm.mjs`;
  const standalone = String.raw`C:\Program Files\pnpm\pnpm.exe`;
  expect(pnpmRound(args, "win32", script)).toEqual([process.execPath, [script, ...direct]]);
  expect(pnpmRound(args, "win32", standalone)).toEqual([standalone, direct]);
  expect(pnpmRound(args, "linux", script)).toEqual(["pnpm", args]);
});

// A direct Node run has no npm_execpath, and Node 25 no longer bundles Corepack.
it("finds npm's pnpm entry beside the Windows PATH shim without a parent manager", () => {
  const prefix = scratchDir("pnpm prefix ");
  const bin = join(prefix, "node_modules", "pnpm", "bin");
  mkdirSync(bin, { recursive: true });
  const entry = join(bin, "pnpm.mjs");
  writeFileSync(join(prefix, "pnpm.cmd"), `@node "${entry}" %*\r\n`);
  writeFileSync(entry, "#!/usr/bin/env node\n");
  const [program, words] = pnpmRound(["exec", "vitest", "run"], "win32", "", prefix);
  expect(program).toBe(process.execPath);
  expect(words[0]).toBe(entry);
});
