import { expect, type Locator, test } from "@playwright/test";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountRoot,
  seedAccountStore,
} from "./accountFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { isTaskRequest, requestToolNames } from "./providerRequest";
import { readSavedData } from "./savedData";
import {
  WEB_SEARCH_CREW_MARKER,
  WEB_SEARCH_NO_TOOL_REPORT,
  webSearchCrew,
} from "./scenarios/webSearchCrew";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * INF-10079's approved plan, part 3: the Web search list in Settings >
 * Intelligence (docs/web-search.md). Codex and Claude show while their plans
 * are connected, every row starts allowed, and a switch turns a row off by
 * keyboard and stays off after a restart. Without connected plans or added
 * services, a crewmate receives no routed web search tool.
 */

let launched: LaunchedApp | undefined;
const stops: (() => Promise<void>)[] = [];

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  while (stops.length) await stops.pop()?.();
});

/** A Codex and a Claude plan account, both on. */
function seedPlans(userDataDir: string): void {
  seedAccountRoot(userDataDir);
  seedAccountStore(userDataDir, "openai-codex", "acct-codex");
  seedAccountAuth(userDataDir, "openai-codex", "acct-codex", {
    "openai-codex": {
      type: "oauth",
      access: "a",
      refresh: "r",
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
    },
  });
  seedAccountStore(userDataDir, "anthropic-claude", "acct-claude");
  seedAccountRegistry(userDataDir, [
    {
      id: "acct-codex",
      providerId: "openai-codex",
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
    {
      id: "acct-claude",
      providerId: "anthropic-claude",
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-08-02T00:00:00Z"),
    },
  ]);
}

async function openIntelligence(app: LaunchedApp): Promise<Locator> {
  await pressWindowKey(app.app, ",", ["meta"]);
  const tab = app.page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  const list = app.page.locator("[data-intelligence-block='web-search']");
  await expect(list).toBeVisible();
  return list;
}

const switchOf = (list: Locator, name: string) =>
  list.getByRole("switch", { name: m.settingsWebSearchAllow({ source: name }) });

const savedChoice = (userDataDir: string) =>
  readSavedData(userDataDir, (db) => new SettingsStore(db).getWebSearch());

test("the Web search list shows connected plans, and a switch turned off by keyboard stays off", async () => {
  const userDataDir = scratchDir("infinitary-web-search-list-");
  seedPlans(userDataDir);
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const { homeDir } = launched;
  let list = await openIntelligence(launched);
  // It sits right after Models.
  await expect(
    launched.page.locator(
      "[data-intelligence-block='models'] + [data-intelligence-block='web-search']",
    ),
  ).toHaveCount(1);
  const rows = list.locator("[data-setting-row]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Codex");
  await expect(rows.nth(0)).toContainText(m.settingsWebSearchCodexUses());
  await expect(rows.nth(0)).toContainText(m.settingsWebSearchCodexWhere());
  await expect(rows.nth(1)).toContainText("Claude");
  await expect(rows.nth(1)).toContainText(m.settingsWebSearchClaudeWhere());
  if (process.env.INFINITARY_WEB_SEARCH_HERO)
    await heroShot(launched.app, launched.page, { region: list, name: "remove-exa-free" });
  for (const name of ["Codex", "Claude"])
    await expect(switchOf(list, name)).toHaveAttribute("aria-checked", "true");

  const codex = switchOf(list, "Codex");
  await pressKey(codex, "Space");
  await expect(codex).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => savedChoice(userDataDir)).toEqual({ codex: false });
  // Tab walks on through the list's switches.
  await launched.page.keyboard.press("Tab");
  await expect(switchOf(list, "Claude")).toBeFocused();

  await launched.close();
  launched = await launchApp({ userDataDir, homeDir, withMockProvider: true });
  list = await openIntelligence(launched);
  await expect(switchOf(list, "Codex")).toHaveAttribute("aria-checked", "false");
  await expect(switchOf(list, "Claude")).toHaveAttribute("aria-checked", "true");
});

test("with no plan connected or service added the Web search list has no source row", async () => {
  launched = await launchApp({ withMockProvider: true });
  const list = await openIntelligence(launched);
  const rows = list.locator("[data-setting-row]");
  await expect(rows).toHaveCount(0);
});

/** The crewmate requests of the task with this title. */
const crewRequests = (app: LaunchedApp, title: string) =>
  (app.mockProvider?.requestBodies() ?? []).filter(
    (body) => !body.includes(FIRSTMATE_PERSONA) && isTaskRequest(body, title),
  );

test("a crewmate with no search source receives no routed web search tool", async () => {
  launched = await launchApp({ withMockProvider: true, scenarios: [webSearchCrew] });
  const app = launched;
  const title = `Electron no source ${WEB_SEARCH_CREW_MARKER}`;
  const input = promptInput(app.page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await input.press("Enter");

  await expect.poll(() => crewRequests(app, title).length, { timeout: 45_000 }).toBeGreaterThan(1);
  const opening = crewRequests(app, title)[0] ?? "";
  expect(requestToolNames(opening)).not.toContain("web_search");
  expect(opening).toContain("You have no web search tool");
  expect(crewRequests(app, title).at(-1)).toContain(WEB_SEARCH_NO_TOOL_REPORT);
});
