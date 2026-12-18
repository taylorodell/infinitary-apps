import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";

it("reports direct platform reads only in production source outside the platform owner", () => {
  const root = scratchDir("infinitary-platform-reader-");
  const plugin = "tests/lint/platform-reader.grit";
  const { overrides } = JSON.parse(readFileSync("biome.json", "utf8")) as {
    overrides: { plugins?: string[] }[];
  };
  mkdirSync(join(root, dirname(plugin)), { recursive: true });
  copyFileSync(plugin, join(root, plugin));
  writeFileSync(
    join(root, "biome.json"),
    JSON.stringify({
      overrides: overrides.filter((rule) => rule.plugins?.includes(`./${plugin}`)),
    }),
  );

  const forbidden = [join("src", "core", "other.ts"), join("src", "shared", "platform.ts")];
  const files = [
    ...forbidden,
    join("src", "core", "platform.ts"),
    join("src", "core", "nested", "other.test.ts"),
    join("tests", "outside.ts"),
  ];
  for (const file of files) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), "export const platform = process.platform;\n");
  }

  const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
  const result = spawnSync(process.execPath, [biome, "lint", "--reporter=json", ...files], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(1);
  const { summary, diagnostics } = JSON.parse(result.stdout) as {
    summary: { unchanged: number };
    diagnostics: { severity: string; message: string; location: { path: string } }[];
  };
  expect(summary.unchanged).toBe(files.length);
  expect(diagnostics.map((d) => d.location.path).sort()).toEqual(forbidden);
  for (const diagnostic of diagnostics) {
    expect(diagnostic.severity).toBe("error");
    expect(diagnostic.message).toContain("Read the host platform through src/core/platform.ts");
  }
});
