import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { requestToolNames, served } from "./providerRequest";
import { readSavedData } from "./savedData";
import {
  WEB_SEARCH_CREW_MARKER,
  WEB_SEARCH_NO_TOOL_REPORT,
  webSearchCrew,
} from "./scenarios/webSearchCrew";
import { starterFor } from "./starters";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * INF-10175's review, the captain's answer (search-beside): a crewmate's web
 * search runs on the crewmate's own computer, on that computer's own
 * accounts, and the home answers only which sources are on, just before each
 * search (docs/web-search.md, "Where it runs"). The home is the built app;
 * the computer that runs work is the helper as the work mode composes it, in
 * this test's own process, joined as another macOS user on this Mac.
 */

const BUILDER = { name: "builder", uid: (process.getuid?.() ?? userInfo().uid) + 1000 };
const MINI = "Mac mini";
const GROK = starterFor("xai", "medium");

const runs: HelperRun[] = [];
const apps: LaunchedApp[] = [];
const stops: (() => Promise<void>)[] = [];
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  await catalogRefreshesSettled();
  for (const app of apps.splice(0)) await app.close();
  while (stops.length) await stops.pop()?.();
});

/** A project where it lives, a bare repository on this disk, and the home's clone of it. */
function projectWithOrigin(): string {
  const root = scratchDir("infinitary-e2e-web-search-beside-");
  const origin = join(root, "origin.git");
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd });
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  git(website, ["add", "-A"]);
  git(website, ["-c", "user.name=E2E", "-c", "user.email=e2e@localhost", "commit", "-qm", "start"]);
  git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  return website;
}

const GROK_ACCOUNT = {
  id: "acct_crew",
  providerId: "xai",
  kind: "api_key" as const,
  label: "Crew",
  enabled: true,
  createdAt: 1,
};

/** A Grok key, the crew's one account; `codex` adds a Codex plan account beside it. */
function seedAccounts(dir: string, codex = false): void {
  seedAccountStore(dir, "xai", "acct_crew");
  seedAccountAuth(dir, "xai", "acct_crew", { xai: { type: "api_key", key: "disposable-key" } });
  if (!codex) {
    seedAccountRegistry(dir, [GROK_ACCOUNT]);
    return;
  }
  seedAccountStore(dir, "openai-codex", "acct_codex_there");
  seedAccountAuth(dir, "openai-codex", "acct_codex_there", {
    "openai-codex": {
      type: "oauth",
      access: "a",
      refresh: "r",
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
    },
  });
  seedAccountRegistry(dir, [
    GROK_ACCOUNT,
    {
      id: "acct_codex_there",
      providerId: "openai-codex",
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: 2,
    },
  ]);
}

/** The stand-in's models, with Grok's crew model answering there too. */
function grokModels(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers.xai = {
    ...config.providers[MOCK_PROVIDER_ID],
    models: [{ id: GROK, name: "Mock Grok", input: ["text", "image"] }],
  };
  return JSON.stringify(config);
}

/** The home, and the Mac mini joined to it from a data folder of its own, in reach. */
async function homeAndComputer(options: { codexThere?: boolean; scenarios?: boolean }) {
  process.env.PI_OFFLINE = "1";
  const userDataDir = scratchDir("infinitary-e2e-web-search-beside-home-");
  seedAccounts(userDataDir);
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    ...(options.scenarios ? { scenarios: [webSearchCrew] } : {}),
    modelsJson: grokModels,
  });
  apps.push(app);
  const { page } = app;
  const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const dataDir = scratchDir("infinitary-e2e-web-search-beside-computer-");
  const port = app.mockProvider?.port;
  if (!port) throw new Error("The stand-in provider did not start.");
  seedAccounts(dataDir, options.codexThere);
  mkdirSync(join(dataDir, "pi-base"), { recursive: true });
  writeFileSync(join(dataDir, "pi-base", "models.json"), grokModels(port));
  const joined = await joinHome({
    text: invite.link,
    dataDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: MINI, user: BUILDER },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  const started = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
  if (!started.ok) throw new Error(started.reason);
  runs.push(started.run);
  await expect
    .poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
    .toBe("in-reach");
  return { app, page, deviceId: joined.grant.deviceId };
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

/** The captain's words, answered by a Firstmate turn that makes `calls`. */
async function ask(app: LaunchedApp, words: string, calls: ScriptedCall[]): Promise<void> {
  if (!app.mockProvider) throw new Error("Asking Firstmate needs the mock provider");
  await waitForFirstmateIdle(app.page);
  const answer = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    calls,
  );
  const input = promptInput(app.page);
  await pressWindowKey(app.app, "l", ["meta"]);
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+A");
  await typeInto(input, words);
  await input.press("Enter");
  await expect
    .poll(answer.outcome, { timeout: 30_000 })
    .toMatchObject({ state: "closed", results: calls.map(() => expect.any(String)) });
}

async function startedTask(page: Page, title: string): Promise<string> {
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  const task = tasks.find((each) => each.title === title);
  if (!task) throw new Error(`No task "${title}" was started`);
  return task.id;
}

test("a Codex plan only the computer that runs work holds shows its switch in the Web search list", async () => {
  test.setTimeout(120_000);
  const { app } = await homeAndComputer({ codexThere: true });
  const list = await openIntelligence(app);
  // The home holds no Codex account; the Mac mini's own is what a crewmate there searches with.
  const rows = list.locator("[data-setting-row]");
  await expect(rows).toHaveCount(1, { timeout: 30_000 });
  await expect(rows.nth(0)).toContainText("Codex");
  const codex = switchOf(list, "Codex");
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await pressKey(codex, "Space");
  await expect(codex).toHaveAttribute("aria-checked", "false");
  await expect
    .poll(() => readSavedData(app.userDataDir, (db) => new SettingsStore(db).getWebSearch()))
    .toEqual({ codex: false });
  const dir = process.env.INFINITARY_WEB_SEARCH_EVIDENCE;
  if (dir) await regionShot(list, join(dir, "web-search-list-codex-there.png"));
});

test("a crewmate on the computer that runs work gets no implicit search source", async () => {
  test.setTimeout(180_000);
  const { app, page, deviceId } = await homeAndComputer({ scenarios: true });
  const { repo } = await page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin(), device: deviceId },
  );
  const goal = `Electron docs: ${WEB_SEARCH_CREW_MARKER}`;
  await ask(app, "Find the showInactive docs for website.", [
    {
      name: "spawn_crewmate",
      args: {
        title: "Find the showInactive docs",
        goal,
        user_words: goal,
        repo_id: repo.id,
        shape: { skipped_plan_because: "A bounded web search" },
      },
    },
  ]);
  const id = await startedTask(page, "Find the showInactive docs");
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(
            (taskId) =>
              window.infinitary.tasks
                .board()
                .then((board) => board.tasks.find((task) => task.id === taskId)),
            id,
          )
        )?.executionDeviceId,
      { timeout: 60_000 },
    )
    .toBe(deviceId);

  const crewRequests = () =>
    (app.mockProvider?.requestBodies() ?? []).filter((body) =>
      body.includes(WEB_SEARCH_CREW_MARKER),
    );
  await expect.poll(crewRequests, { timeout: 90_000 }).not.toHaveLength(0);
  const opening = crewRequests()[0] ?? "";
  expect(requestToolNames(opening)).not.toContain("web_search");
  await expect
    .poll(() => crewRequests().at(-1) ?? "", { timeout: 90_000 })
    .toContain(WEB_SEARCH_NO_TOOL_REPORT);
});
