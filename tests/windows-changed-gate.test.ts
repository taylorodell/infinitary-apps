import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { biomeStep, biomeSteps, lintSteps } from "../scripts/check-changed.ts";
import { layoutProblems } from "../scripts/generate-messages.ts";
import { normalizedRawImportsPlugin } from "../scripts/text-files.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

// The Windows fork's changed gate must check the same inputs as an LF checkout.
const windowsText = (path: string) => readFileSync(path, "utf8").replaceAll(/\r?\n/g, "\r\n");

describe("the changed gate on Windows", () => {
  it("launches pnpm via Node and checks a large file list once, with every option", () => {
    const files = readdirSync("tests")
      .filter((file) => file.endsWith(".test.ts"))
      .map((file) => `tests/${file}`);
    const biome = biomeStep(files);
    if (!biome) throw new Error("No test files to lint");
    const dispatcher = String.raw`C:\Program Files\nodejs\node_modules\corepack\dist\pnpm.js`;
    const steps = lintSteps(biome, files.length, "win32", dispatcher);
    const prefix = [dispatcher, ...biome.args.slice(0, -files.length)];
    expect(steps.length).toBeGreaterThan(1);
    for (const step of steps) {
      expect(step.command).toBe(process.execPath);
      expect(step.args.slice(0, prefix.length)).toEqual(prefix);
      expect([step.command, ...step.args].join(" ").length).toBeLessThan(8192);
    }
    expect(steps.flatMap((step) => step.args.slice(prefix.length))).toEqual(files);
    expect(lintSteps(biome, files.length, "linux")).toEqual([biome]);
  });

  it("keeps the standalone pnpm executable for Biome and adherence without Corepack", () => {
    const exe = String.raw`C:\Program Files\pnpm\pnpm.exe`;
    const file = "src/renderer/src/app/cardActions.ts";
    const biome = biomeStep([file]);
    if (!biome) throw new Error("No Biome step");
    const adherence = {
      label: "adherence",
      command: "pnpm",
      args: [
        "exec",
        "eslint",
        "--config",
        "eslint.adherence.config.mjs",
        "--no-config-lookup",
        file,
      ],
    };
    for (const step of [biome, adherence]) {
      expect(lintSteps(step, 1, "win32", exe)).toEqual([{ ...step, command: exe }]);
    }
  });

  it("formats CRLF and newly written LF sources separately without dropping other paths", () => {
    const dir = scratchDir("infinitary-biome-");
    const crlf = join(dir, "card-leave.test.ts");
    const lf = join(dir, "old-names.test.ts");
    writeFileSync(crlf, windowsText("tests/card-leave.test.ts"));
    writeFileSync(lf, readFileSync("tests/old-names.test.ts", "utf8").replaceAll("\r\n", "\n"));
    const docs = "docs/testing.md";
    const steps = biomeSteps([crlf, lf, docs], [crlf, lf], "win32");
    expect(steps).toHaveLength(2);
    expect(steps.find((step) => step.args.includes(crlf))?.args).toContain("--line-ending=crlf");
    const other = steps.find((step) => step.args.includes(lf));
    expect(other?.args).toContain(docs);
    expect(other?.args).not.toContain("--line-ending=crlf");
  });

  it("accepts a CRLF message catalog but still rejects formatting drift", () => {
    const welcome = windowsText("src/shared/i18n/messages/en/welcome.json");
    expect(layoutProblems({ en: { welcome } })).toEqual([]);
    expect(layoutProblems({ en: { welcome: welcome.trimEnd() } })).toHaveLength(1);
  });

  it("embeds raw CSS as LF text before Vite escapes line endings in JavaScript", () => {
    const root = scratchDir("infinitary-raw-css-");
    const file = join(root, "spacing.css");
    writeFileSync(file, ":root {\r\n  --space-1: 4px;\r\n  --space-2: 8px;\r\n}\r\n");
    expect(normalizedRawImportsPlugin().load(`${file}?raw`)).toBe(
      'export default ":root {\\n  --space-1: 4px;\\n  --space-2: 8px;\\n}\\n";',
    );
  });
});
