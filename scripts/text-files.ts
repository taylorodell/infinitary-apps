import { readFileSync } from "node:fs";

/** A repository text file's content, independent of the checkout's line endings. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Compare module and repository paths after Windows and Vite use their preferred separators. */
export function normalizePathSeparators(path: string): string {
  return path.replaceAll("\\", "/");
}

/** Vite's raw imports keep checkout line endings out of generated JavaScript. */
export function normalizedRawImportsPlugin(): {
  name: string;
  enforce: "pre";
  load(id: string): string | undefined;
} {
  return {
    name: "normalized-raw-imports",
    enforce: "pre",
    load(id) {
      const query = id.indexOf("?");
      if (query < 0 || !new URLSearchParams(id.slice(query + 1)).has("raw")) return undefined;
      return `export default ${JSON.stringify(readTextFile(id.slice(0, query)))};`;
    },
  };
}

/** Replace a path and its generated suffix inside JSON values before separators are escaped again. */
export function replaceJsonPath(json: string, path: string, replacement: string): string {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const paths = new RegExp(`${escaped}(?:[\\\\/][A-Za-z0-9._-]+)*`, "g");
  const rendered = JSON.stringify(
    JSON.parse(json),
    (_key, value) =>
      typeof value === "string"
        ? value.replace(paths, (found) => `${replacement}${normalizePathSeparators(found.slice(path.length))}`)
        : value,
    2,
  );
  return json.endsWith("\n") ? `${rendered}\n` : rendered;
}

/** Read checked-out text with the same logical content on LF and CRLF checkouts. */
export function readTextFile(path: string): string {
  return normalizeLineEndings(readFileSync(path, "utf8"));
}

/** Whether a checked-out text file matches generated text, ignoring only line endings. */
export function textFileMatches(path: string, expected: string): boolean {
  try {
    return readTextFile(path) === normalizeLineEndings(expected);
  } catch {
    return false;
  }
}

/** Whether a generated file matches; binary outputs remain byte-exact. */
export function generatedFileMatches(path: string, expected: string | Buffer): boolean {
  if (typeof expected === "string") return textFileMatches(path, expected);
  try {
    return readFileSync(path).equals(expected);
  } catch {
    return false;
  }
}
