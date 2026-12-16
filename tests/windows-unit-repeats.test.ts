import { win32 } from "node:path";
import { expect, it } from "vitest";
import { directUnitReach, unitFiles } from "../scripts/unit-reach.ts";
import { pnpmRound } from "../scripts/unit-repeats.ts";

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
  const args = ["exec", "vitest", "run", "--retry", "0", "tests/check-changed-lint-count.test.ts"];
  const script = String.raw`C:\Program Files\pnpm\bin\pnpm.mjs`;
  const standalone = String.raw`C:\Program Files\pnpm\pnpm.exe`;
  expect(pnpmRound(args, "win32", script)).toEqual([process.execPath, [script, ...args]]);
  expect(pnpmRound(args, "win32", standalone)).toEqual([standalone, args]);
  expect(pnpmRound(args, "linux", script)).toEqual(["pnpm", args]);
});
