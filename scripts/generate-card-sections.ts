import { readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { staleGeneratedFile } from "./github-errors.ts";
import { readTextFile, textFileMatches } from "./text-files.ts";

// The app's default card sections are files a person reads and a runbook
// copies (docs/forge.md, "A section"); every bundle and plain-Node consumer
// draws them from this copy, which cannot depend on where the files sit.
const root = fileURLToPath(new URL("../resources/card-sections/", import.meta.url));
const output = fileURLToPath(
  new URL("../src/core/forge/appCardSections.generated.json", import.meta.url),
);
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
    )
    .sort();
const manifest = JSON.parse(readTextFile(join(root, "manifest.json")));
const files = Object.fromEntries(
  walk(root)
    .map((path) => relative(root, path).split(sep).join("/"))
    .filter((path) => path !== "manifest.json")
    .map((path) => [path, readTextFile(join(root, path))]),
);
const text = `${JSON.stringify({ manifest, files }, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (!textFileMatches(output, text))
    throw staleGeneratedFile(
      "src/core/forge/appCardSections.generated.json",
      "node scripts/generate-card-sections.ts",
    );
} else writeFileSync(output, text);
