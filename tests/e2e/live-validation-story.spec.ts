import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { presentationMarkdown } from "../../src/core/forge/presentation";
import { ChangePresentations } from "../../src/core/orchestrator/changePresentations";
import { appPathsFor, crewmateCardPicturesDir } from "../../src/core/paths";
import { stageChangePresentation } from "../../src/core/pi/changePresentation";
import { keepValidationEvidence } from "../../src/core/pi/validationEvidence";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { MAXIMIZE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import { fileSizeWords } from "../../src/shared/attachments";
import { liveValidationLine } from "../../src/shared/liveValidationSummary";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { cardBody } from "./frames";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, windowShot } from "./pictures";
import { expandDock, openGroup, openRecord, pressRow, recordCard, recordFrame } from "./rails";
import { MOCK_GITHUB_STORY } from "./scenarios/changeStory";
import { expectNoCard, noteDone, shownCard, shownEntry, stageAtRest } from "./stack";
import { pressKey } from "./windowKeys";

/** The words this journey gives its kept log, which name its line and the reader. */
const READING_LOG = "The reopened task reading";

/** Accepted live-validation view plan: real saved note readings feed the real evidence keeper,
 * story preparer and completion renderer. The reviewer is a typed stand-in, not an independent
 * judgment of this change. No account, shared service, keychain or running program is borrowed.
 * Completion is the same recorded count on the card, both description formats and task record,
 * with a keyboard-opened transcript containing the actual reopened note reading: on the card it
 * opens in the log reader from a name-and-size line, never inside the card (INF-3887).
 */
test("a saved story shows its recorded scenarios and opens their kept evidence", async () => {
  const userDataDir = scratchDir("infinitary-validation-story-");
  const { branchHead } = seedRepo(userDataDir);
  const head = branchHead("main");
  const id = "validation-story";
  const title = "feat: keep the check reading visible";
  const note = "The saved reading remains available after reopening the task record.";
  let db = openDatabase(userDataDir);
  let tasks = new TaskService({ db, strict: true });
  seedTask(tasks, { id, title, status: "idle" });
  tasks.note(id, note, { news: false });
  db.close();
  db = openDatabase(userDataDir);
  tasks = new TaskService({ db, strict: true });
  const readings = tasks.timeline(id);
  expect(readings.some((event) => event.text === note)).toBe(true);
  const transcript = join(userDataDir, "saved-readings.json");
  // e2e-fixture: input -- feed actual reopened readings to the real evidence keeper
  writeFileSync(transcript, JSON.stringify(readings, null, 2));
  // e2e-fixture: input -- a real committed app picture exercises the retained image viewer, not the persistence claim
  copyFileSync(
    resolve("release-notes/pictures/action-reply-line-dark.webp"),
    join(userDataDir, "earlier-view.webp"),
  );
  const media = crewmateCardPicturesDir(appPathsFor(userDataDir), id);
  const scenario = {
    id: "reopen-reading",
    source: "Accepted plan: show each scenario with its kept evidence.",
    importance: "required" as const,
    action: "Save a task reading and reopen it",
    expected: "The saved reading is still present.",
    adverse: "An absent reading is not a pass.",
    environment: "Disposable task database",
    signal: "The reopened record contains the saved reading.",
    boundary: "Task storage API",
  };
  tasks.delivery.recordLiveValidation(
    id,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "Exercise retained records for the validation view.",
      scenarios: [scenario],
    },
    { head },
  );
  tasks.delivery.recordLiveValidation(
    id,
    await keepValidationEvidence(
      {
        kind: "run",
        id: "reopened-reading",
        head,
        scenarioRevision: 1,
        completion: "complete",
        verdict: "go",
        reason: "The reopened record contains the actual reading.",
        observations: [
          {
            scenario: scenario.id,
            result: "pass",
            live: true,
            actual: note,
            evidence: ["readings", "picture"],
            standIns: [],
            unproven: [],
            attempted: [],
          },
        ],
        evidence: [
          { id: "readings", path: "saved-readings.json", description: READING_LOG },
          {
            id: "picture",
            path: "earlier-view.webp",
            description: "An earlier app view, not proof of the saved reading",
          },
        ],
      },
      { taskId: id, worktree: userDataDir, dir: media },
    ),
    { head },
  );
  tasks.delivery.recordLiveValidation(
    id,
    {
      kind: "review",
      head,
      revision: 1,
      code: "clear",
      coverage: "complete",
      coverageReason: "The persistence scenario has its reopened reading.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "Typed reviewer fixture accepts the persisted reading.",
    },
    {
      head,
      reviewer: "fixture-reviewer",
      assignment: { head, revision: 1, scenarioRevision: 1, effects: [] },
    },
  );
  seedDelivery(tasks, id, { headSha: head, validationHead: head });
  const presentations = new ChangePresentations({
    tasks,
    mediaDir: () => media,
    head: async () => head,
  });
  const staged = await stageChangePresentation(
    {
      ...MOCK_GITHUB_STORY,
      title,
      base: head,
      head,
      publishable: true,
      validationRows: [{ id: scenario.id, scenario: scenario.action, evidence: note }],
    },
    { taskId: id, worktree: userDataDir, dir: media },
  );
  const revision = await presentations.prepare(id, staged, { kind: "local", project: "sample" });
  const completion = await presentations.completion(id, revision, head);
  const story = tasks.delivery.changePresentation(id)!.revisions.at(-1)!;
  const line = liveValidationLine(story.liveValidation!);
  for (const host of ["github.com", "gitlab.com"]) {
    const description = presentationMarkdown(
      {
        ...story,
        destination: {
          host,
          projectId: 1,
          fullName: "sample/project",
          visibility: "public",
        },
      },
      new Map(),
      "passed",
    );
    expect(description).toContain("| Scenario | Result | Evidence |");
    expect(description).toContain("Passed live");
    expect(description).toContain("1 of 1 scenarios driven live in the product");
    expect(description).not.toContain(transcript);
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) writeFileSync(join(evidence, `${host}-validation.md`), description);
  }
  new CardStore(db).upsert({
    id: "validation-card",
    title,
    body: completion.body,
    pictures: completion.pictures,
    createdAt: Date.now(),
    author: "firstmate",
    meta: "firstmate",
    priority: 50,
    status: "ready",
    taskId: id,
    actions: [],
  });
  tasks.close(id, { status: "done", reason: "merged", actor: "host" });
  db.close();
  const launched = await launchApp({ userDataDir });
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 1000 });
    await expect(shownCard(page, title)).toBeVisible();
    const frame = cardBody(page, title);
    const table = frame.locator("[data-live-validation]");
    await expect(table).toContainText(line);
    await expect(table.getByRole("columnheader")).toHaveText(["Scenario", "Result", "Evidence"]);
    // INF-3887: a kept log is one line, its name and size, and its text never
    // rides the card; Enter on it opens the log reader over the card.
    const transcriptControl = table.getByRole("button", { name: READING_LOG });
    const kept = readFileSync(transcript);
    await expect(transcriptControl.locator("xpath=..")).toContainText(fileSizeWords(kept.length));
    await expect(table.locator("pre")).toHaveCount(0);
    // The note is the row's own evidence sentence too; the kept log's copy of it is not on the card.
    expect(completion.body.split(note)).toHaveLength(2);
    await pressKey(transcriptControl, "Enter");
    const reader = page.locator("[data-log-reader]");
    await expect(reader).toBeVisible();
    await expect(reader.locator("[data-log-name]")).toHaveText(READING_LOG);
    await expect(reader.locator("[data-log-text]")).toContainText(note);
    expect(
      JSON.parse(kept.toString("utf8")).some((event: { text: string }) => event.text === note),
    ).toBe(true);
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir) {
      // The pictures wait for the reader's fade in to end.
      await expect(reader).toHaveCSS("opacity", "1");
      await windowShot(page, join(evidenceDir, "log-reader-after.png"));
      await heroShot(launched.app, page, {
        region: reader.locator("[data-log-text]"),
        anchors: [reader.locator("[data-log-name]")],
        name: "proof-log-reader",
      });
    }
    await page.keyboard.press("Escape");
    await expect(reader).toBeHidden();
    const pictureControl = table
      .getByText("An earlier app view, not proof of the saved reading", { exact: true })
      .first();
    await pressKey(pictureControl, "Enter");
    const keptImage = table.locator("img");
    await pressKey(keptImage, "Enter");
    const viewer = page.locator("[data-picture-viewer]");
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await pressKey(pictureControl, "Enter");
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) {
      await regionShot(table, join(evidence, "validation-table-after.png"));
      await heroShot(launched.app, page, { region: table, name: "live-validation-table" });
    }
    // A task row first shows an unread outcome card. Read it before opening history.
    await pressKey(noteDone(page), "Enter");
    await expectNoCard(page, title);
    await expandDock(page, "now");
    await openGroup(page, "landed");
    const detail = await page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);
    await pressRow(page, detail.key);
    const record = recordFrame(page);
    await pressKey(record.locator('[data-record-section="details"] > summary'), "Enter");
    const validation = record.locator('[data-record-section="validation"]');
    await expect(validation).toContainText(line);
    await expect(validation.getByRole("columnheader")).toHaveText([
      "Scenario",
      "Result",
      "Evidence",
    ]);
    await pressKey(validation.getByText("Open kept evidence", { exact: true }), "Enter");
    await expect(validation.locator("pre")).toContainText(note);
    if (evidence) {
      await pressKey(validation.getByText("Open kept evidence", { exact: true }), "Enter");
      await regionShot(validation, join(evidence, "validation-record-after.png"));
    }
  } finally {
    await launched.close();
  }
});

// INA-320: the record connects a declared promise to its actual check and retained evidence.
test("Outcomes opens a filed promise's check and evidence with the keyboard", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-outcome-record-");
  const { branchHead } = seedRepo(userDataDir);
  const head = branchHead("main");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const goal = "Keep a saved reading available after reopening the task.";
  const plan = seedTask(tasks, {
    id: "reading-plan",
    title: "Plan to keep saved readings",
    status: "completed",
    intent: { goal, userWords: goal },
    shape: { kind: "plan", deliverable: "answer" },
  });
  const task = seedTask(tasks, {
    id: "reading",
    title: "Keep saved readings",
    status: "queued",
    startPolicy: "on-request",
    intent: { goal, userWords: goal },
    shape: { kind: "implement", basis: plan.id },
  });
  const part = {
    id: "readings",
    title: task.title,
    goal,
    kind: "implement" as const,
    needs: [],
    outcomes: [{ id: "keep-reading", goalQuote: goal }],
  };
  seedDelivery(tasks, plan.id, {
    requiredActionOffer: {
      cardId: "reading-plan-card",
      offerId: "reading-plan-offer",
      actions: [],
      chain: {
        parts: [part],
        stepNeeds: {},
        filed: { at: Date.now(), tasks: { [part.id]: task.id }, changes: [], parts: [part] },
      },
    },
  });
  const outcome = tasks.delivery.outcomes(task);
  if (!outcome) throw new Error("Expected the filed plan's declaration");
  const scenario = {
    id: "reopen",
    source: goal,
    importance: "required" as const,
    action: "Reopen a saved reading",
    expected: "The reading remains available.",
    adverse: "A missing reading fails.",
    environment: "Disposable task database",
    signal: "The reading appears in the record.",
    boundary: "Task storage API",
  };
  tasks.delivery.recordChangeEvidence(task.id, { validationHead: head });
  tasks.delivery.recordLiveValidation(
    task.id,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "Check whether saved readings survive a restart.",
      scenarios: [scenario],
      outcomeLinks: [
        { outcomeId: "keep-reading", sourceToken: outcome.sourceToken, scenarioIds: [scenario.id] },
      ],
    },
    { head },
  );
  const note = "The saved reading remains available after reopening the task record.";
  tasks.note(task.id, note, { news: false });
  db.close();
  const reopened = openDatabase(userDataDir);
  const restored = new TaskService({ db: reopened, strict: true });
  const reopenedTask = restored.get(task.id);
  if (!reopenedTask) throw new Error("Expected the reopened task record");
  expect(restored.delivery.outcomes(reopenedTask)?.sourceToken).toBe(outcome.sourceToken);
  const saved = restored.timeline(task.id).find(({ text }) => text === note);
  if (!saved) throw new Error("The reopened task has no saved reading");
  writeFileSync(join(userDataDir, "reading.json"), JSON.stringify(saved));
  restored.delivery.recordLiveValidation(
    task.id,
    await keepValidationEvidence(
      {
        kind: "run",
        id: "reading-run",
        head,
        scenarioRevision: 1,
        completion: "complete",
        verdict: "go",
        reason: "The reopened record contains the saved reading.",
        observations: [
          {
            scenario: scenario.id,
            result: "pass",
            actual: saved.text,
            live: true,
            evidence: ["saved-reading"],
            standIns: [],
            unproven: [],
            attempted: [],
          },
        ],
        evidence: [
          { id: "saved-reading", path: "reading.json", description: "Reopened reading transcript" },
        ],
      },
      {
        taskId: task.id,
        worktree: userDataDir,
        dir: crewmateCardPicturesDir(appPathsFor(userDataDir), task.id),
      },
    ),
    { head },
  );
  reopened.close();
  const homeDir = scratchDir("infinitary-outcome-home-");
  const env: Record<string, string> =
    process.platform === "win32"
      ? {
          USERPROFILE: homeDir,
          APPDATA: join(homeDir, "AppData", "Roaming"),
          LOCALAPPDATA: join(homeDir, "AppData", "Local"),
        }
      : {};
  for (const directory of [
    env.APPDATA,
    env.LOCALAPPDATA,
    join(homeDir, "Desktop"),
    join(homeDir, "Downloads"),
    join(homeDir, "Documents"),
  ])
    if (directory) mkdirSync(directory, { recursive: true });
  const launched = await launchApp({ userDataDir, homeDir, withMockProvider: true, env });
  try {
    const { page, app } = launched;
    await resizeWindow(app, page, { width: 1260, height: 900 });
    await expandDock(page, "now");
    await openGroup(page, "backlog");
    const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
    expect(detail.outcomes?.items[0]?.status).toBe("observed");
    await openRecord(page, task.key, task.id);
    await shownEntry(page).getByRole("button", { name: MAXIMIZE_LABEL, exact: true }).click();
    await stageAtRest(page);
    const record = recordFrame(page);
    const outcomes = record.locator('[data-record-section="outcomes"]');
    await expect(outcomes).toBeHidden();
    await pressKey(record.locator('[data-record-section="details"] > summary'), "Enter");
    await expect(outcomes).toContainText(goal);
    await expect(outcomes).toContainText("Observed live");
    await expect(outcomes).not.toContainText("Verified");
    const control = outcomes.getByRole("button", { name: scenario.action });
    await pressKey(control, "Enter");
    await expect(record.locator('[data-validation-check="reopen"]')).toBeFocused();
    const transcriptControl = outcomes
      .locator("summary")
      .filter({ hasText: "Reopened reading transcript" });
    await pressKey(transcriptControl, "Enter");
    await expect(outcomes.locator("pre")).toContainText(note);
    await pressKey(transcriptControl, "Enter");
    await expect(outcomes.locator("pre")).toBeHidden();
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir) await regionShot(recordCard(page), join(evidenceDir, "info-more-after.png"));
    const heroDir = process.env.OUTCOMES_HERO_DIR;
    if (heroDir)
      await heroShot(app, page, { region: outcomes, name: "plan-outcome-evidence", dir: heroDir });
  } finally {
    await launched.close();
  }
});
