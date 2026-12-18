import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";

// The panel journey disappeared from a branch request when three Retry matches
// filled its explanation before the selector reached the edited rail owner.
it("requests the rail reader even after three matches that only affect the sweep", () => {
  const spec = "tests/e2e/personal-panels-hardening.spec.ts";
  const screen = "src/renderer/src/character/crew/CrewOrbit.tsx";
  const messages = [
    "src/core/orchestrator/firstmateSeat.ts",
    "src/core/orchestrator/holds.ts",
    "src/shared/quota.ts",
  ];
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
  const sourceDiff = messages
    .map((file) => {
      const line = readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((text) => /["`].*\bRetry\b/.test(text));
      if (!line) throw new Error(`No Retry message in ${file}`);
      return `diff --git a/${file} b/${file}\n-${line}`;
    })
    .join("\n");
  const change = { specs: [spec], read, sourceDiff, changed: messages };
  const words = select(change);
  expect(words.get(spec)).toHaveLength(3);
  expect(requested(words).has(spec)).toBe(false);

  const combined = select({ ...change, changed: [...messages, screen] });
  expect(requested(combined).get(spec)).toEqual([`reads data-rail, which ${screen} draws`]);
});
