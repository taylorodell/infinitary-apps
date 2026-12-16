import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { reflowMarkdown, sentenceLineFiles } from "../scripts/reflow-docs.ts";
import {
  generatedFileMatches,
  normalizedRawImportsPlugin,
  readTextFile,
  replaceJsonPath,
  textFileMatches,
} from "../scripts/text-files.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

const REPO_ROOT = resolve(__dirname, "..");

describe("one sentence per line", () => {
  it("holds the docs, the primitives and the design skill to it", () => {
    const files = sentenceLineFiles(REPO_ROOT);
    expect(files).toContain("docs/testing.md");
    expect(files).toContain("primitives/README.md");
    expect(files).toContain(".claude/skills/infinitary-design/readme.md");
    expect(files.some((file) => file.includes("/vendor/"))).toBe(false);
    const unfinished = files.filter((file) => {
      const text = readTextFile(join(REPO_ROOT, file));
      return reflowMarkdown(text) !== text;
    });
    // Fix with: node scripts/reflow-docs.ts --write
    expect(unfinished).toEqual([]);
  });

  it("puts each sentence of a paragraph or a list item on a line of its own", () => {
    expect(reflowMarkdown("One rule. Two rules! Three? `Four` ends.\n")).toBe(
      "One rule.\nTwo rules!\nThree?\n`Four` ends.\n",
    );
    expect(reflowMarkdown("- **Bold lead.** Then a second.\n  1. Nested one. And two.\n")).toBe(
      "- **Bold lead.**\n  Then a second.\n  1. Nested one.\n     And two.\n",
    );
  });

  it("reads a Windows checkout as the same paragraph and generated text", () => {
    const lf = "One rule.\nTwo rules.\n\n```\nCode stays.\n```\n";
    const crlf = lf.replaceAll("\n", "\r\n");
    const file = join(scratchDir("windows-line-endings-"), "generated.txt");
    writeFileSync(file, crlf);
    expect(reflowMarkdown(crlf)).toBe(lf);
    expect(readTextFile(file)).toBe(lf);
    expect(normalizedRawImportsPlugin().load(`${file.replaceAll("\\", "/")}?raw`)).toBe(
      'export default "One rule.\\nTwo rules.\\n\\n```\\nCode stays.\\n```\\n";',
    );
    expect(textFileMatches(file, lf)).toBe(true);
    expect(generatedFileMatches(file, lf)).toBe(true);
    expect(generatedFileMatches(file, Buffer.from(lf))).toBe(false);
    expect(textFileMatches(file, "One different rule.\nTwo rules.\n")).toBe(false);
  });

  it("normalizes the real conversation overflow path from a Windows kept directory", () => {
    const fixture = readFileSync(
      join(
        REPO_ROOT,
        "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneConversation.generated.json",
      ),
      "utf8",
    );
    const kept = String.raw`C:\Users\Taylor\AppData\Local\Temp\phone-conversation-abc`;
    const stable = "/kept/overflow/pasted-text-00000001.txt";
    const windows = String.raw`${kept}\overflow\pasted-text-12345678.txt`;
    const renderedOnWindows = `${JSON.stringify(
      JSON.parse(fixture),
      (_key, value) => (typeof value === "string" ? value.replaceAll(stable, windows) : value),
      2,
    )}\n`;
    const repaired = replaceJsonPath(renderedOnWindows, kept, "/kept").replace(
      /(\/kept\/overflow\/[a-z-]+-)([0-9a-f]{8})\.txt/g,
      "$100000001.txt",
    );
    expect(JSON.parse(repaired)).toEqual(JSON.parse(fixture));
    expect(repaired).toContain(stable);
    expect(repaired).not.toContain("Users");
  });

  it("joins a hard-wrapped paragraph before it splits it", () => {
    expect(reflowMarkdown("A sentence wrapped\nover two lines. And a\nsecond one.\n")).toBe(
      "A sentence wrapped over two lines.\nAnd a second one.\n",
    );
  });

  it("splits no abbreviation, code span, tag, or place a line would leave its paragraph", () => {
    const kept = [
      "Use a stub, e.g. `Foo`, or a fake, i.e. Bar, before it runs.",
      'Run `pnpm check. Then` and <a title="x. Y">this</a> together.',
      "The count fell in 2026. 1. is not a list here.",
      "It ends with a dash. - not a list item.",
    ];
    for (const text of kept) expect(reflowMarkdown(text)).toBe(text);
  });

  it("ends a sentence at a one-letter unit after a number, as at an ordinary word", () => {
    // Main's check failed on docs/ios.md: "within 15 s." read as an initial, so the
    // reflow wanted these two sentences joined on one line.
    const text =
      "Failed rounds wait 2, 4 and 8 s and so on, so a computer that comes back is found within 15 s.\n" +
      "A welcome that replays brings every push the phone missed.\n";
    expect(reflowMarkdown(text)).toBe(text);
  });

  it("leaves code, tables, headings, HTML, quotes and hard breaks as written", () => {
    const kept = [
      "# A heading. With two sentences.",
      "```\nCode. Stays.\n```",
      "| A. B. | C |\n| --- | --- |\n| D. E. | F |",
      "<details>\nRaw HTML. Stays.\n</details>",
      "> A quote. Stays.",
      "A hard break.  \nKept. As written.",
      "---\nname: front-matter\ndescription: One. Two.\n---",
    ];
    for (const text of kept) expect(reflowMarkdown(text)).toBe(text);
  });

  it("changes nothing on a second pass", () => {
    const text = readFileSync(join(REPO_ROOT, "docs/testing.md"), "utf8");
    const once = reflowMarkdown(text.replaceAll("\n- ", "\n- Lead. "));
    expect(reflowMarkdown(once)).toBe(once);
  });
});
