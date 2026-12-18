import { describe, expect, it } from "vitest";
import { placed, sessionHostHooks } from "../../../tests/helpers/sessionHostWorld";

/**
 * A routed search on a computer that runs work still reads the home's live
 * choice before use. Added services are sent by the home because only the
 * home keeps their keys (docs/web-search.md, "Where it runs").
 */
sessionHostHooks();

async function searchThere(choice: Record<string, unknown>) {
  const at = await placed({
    webSearch: { accounts: async () => [], claudeLoginHere: "claude" },
  });
  at.home.answer("inf:work:web-search-choice", { choice, models: {} });
  at.home.answer("inf:work:web-search-service", {
    searched: true,
    sources: [
      {
        title: "BrowserWindow | Electron",
        url: "https://www.electronjs.org/docs/latest/api/browser-window",
        excerpt: "",
      },
    ],
  });
  at.spec.tools = [...at.spec.tools, "web_search"];
  await at.open();
  const tool = at.opened[0]?.tools?.find((served) => served.name === "web_search");
  expect(tool).toBeDefined();
  const output = await tool?.run({ query: "electron showInactive" });
  const text = typeof output === "string" ? output : (output as { text: string }).text;
  return { text, asked: at.home.effects.map((effect) => effect.channel) };
}

describe("a crewmate's web search on a computer that runs work", () => {
  it("asks the home to search with an added service while its row is on", async () => {
    const { text, asked } = await searchThere({ added: ["brave"] });
    expect(text).toMatch(/^web_search "electron showInactive" with Brave Search: 1 page\./);
    const searchAsks = asked.filter((channel) => channel.startsWith("inf:work:web-search"));
    expect(searchAsks).toEqual([
      "inf:work:web-search-choice",
      "inf:work:web-search-choice",
      "inf:work:web-search-service",
    ]);
  });

  it("sends nothing when the home has every row off", async () => {
    const { text, asked } = await searchThere({ codex: false, claude: false });
    expect(text).toMatch(/^web_search "electron showInactive" sent nothing/);
    expect(asked).not.toContain("inf:work:web-search-service");
  });
});
