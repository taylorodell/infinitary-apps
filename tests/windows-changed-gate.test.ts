import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { portableStep, splitStepFiles } from "../scripts/check-changed.ts";
import {
  glossaryProblems,
  inlineCatalogPlugin,
  layoutProblems,
  readCatalogFiles,
  readGlossaries,
} from "../scripts/generate-messages.ts";
import { reflowMarkdown } from "../scripts/reflow-docs.ts";
import { releaseFileBytes, releaseLedgerPath } from "../scripts/release-notes.ts";
import { portableBuildArgs } from "../scripts/typecheck.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

describe("the changed gate on Windows", () => {
  it("keeps release-ledger paths and immutable hashes independent of Windows conventions", () => {
    expect(releaseLedgerPath("releases", "C:\\repo\\release-notes\\releases\\1.2.3.json")).toBe(
      "release-notes/releases/1.2.3.json",
    );
    expect(releaseLedgerPath("changes", "C:\\repo\\release-notes\\changes\\change.json")).toBe(
      "release-notes/changes/change.json",
    );
    const crlf = join(scratchDir("infinitary-release-path-"), "manifest.json");
    writeFileSync(crlf, '{\r\n  "version": "1.0.0"\r\n}\r\n');
    expect(releaseFileBytes(crlf)).toEqual(Buffer.from('{\n  "version": "1.0.0"\n}\n'));
  });

  it("launches pnpm through Node on Windows", () => {
    const packageManager = join("C:\\tools", "pnpm.cjs");
    expect(
      portableStep(
        { label: "biome", command: "pnpm", args: ["exec", "biome", "check"] },
        "win32",
        "C:\\Program Files\\nodejs\\node.exe",
        packageManager,
      ),
    ).toEqual({
      label: "biome",
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [packageManager, "exec", "biome", "check"],
    });
  });

  it("splits large Windows lint commands before their file list reaches the process limit", () => {
    const files = Array.from(
      { length: 300 },
      (_, index) => `${"long-path/".repeat(12)}file-${index}.ts`,
    );
    const steps = splitStepFiles(
      { label: "biome", command: "pnpm", args: ["exec", "biome", "check", "--flag", ...files] },
      4,
      "win32",
    );
    expect(steps.length).toBeGreaterThan(1);
    expect(steps.flatMap((step) => step.args.slice(4))).toEqual(files);
    expect(steps.every((step) => step.args.length < 300)).toBe(true);
  });

  it("checks generated catalogs independent of a Windows checkout's line endings", () => {
    const root = resolve(__dirname, "..");
    const { files, strays } = readCatalogFiles(root);
    const crlfFiles = Object.fromEntries(
      Object.entries(files).map(([tag, areas]) => [
        tag,
        Object.fromEntries(
          Object.entries(areas).map(([area, text]) => [area, text.replaceAll(/\r?\n/g, "\r\n")]),
        ),
      ]),
    );
    expect(layoutProblems(crlfFiles, strays)).toEqual([]);
    const crlfGlossaries = Object.fromEntries(
      Object.entries(readGlossaries(root)).map(([path, text]) => [
        path,
        text.replaceAll(/\r?\n/g, "\r\n"),
      ]),
    );
    expect(glossaryProblems(crlfGlossaries)).toEqual([]);
  });

  it("reflows Windows Markdown without changing its line endings", () => {
    expect(reflowMarkdown("First sentence. Second sentence.\r\n")).toBe(
      "First sentence.\r\nSecond sentence.\r\n",
    );
  });

  it("normalizes raw CSS before Vite embeds it in generated bundles", () => {
    const root = scratchDir("infinitary-raw-css-");
    const file = join(root, "tokens.css");
    writeFileSync(file, "/* first */\r\n:root {\r\n  color: white;\r\n}\r\n");
    expect(inlineCatalogPlugin(root).load(`${file}?raw`)).toBe(
      'export default "/* first */\\n:root {\\n  color: white;\\n}\\n"',
    );
  });

  it("checks every referenced project in portable project mode", () => {
    const cwd = scratchDir("infinitary-typecheck-projects-");
    writeFileSync(
      join(cwd, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.node.json" }, { path: "./tsconfig.web.json" }],
      }),
    );
    expect(portableBuildArgs(cwd, ["--pretty", "false"])).toEqual([
      ["-p", "./tsconfig.node.json", "--pretty", "false"],
      ["-p", "./tsconfig.web.json", "--pretty", "false"],
    ]);
  });
});
