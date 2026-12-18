import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { GUARD, savedPlanBuild } from "../../../tests/helpers/planCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { crewmateCardPicturesDir } from "../paths";
import { keepValidationEvidence, keptValidationEvidenceAvailable } from "../pi/validationEvidence";
import { seedTask } from "../tasks/seedTask";
import { exportTaskRecords, parseTaskExport } from "../tasks/taskExport";
import { queryTasks } from "../tasks/taskQuery";
import { TaskService } from "../tasks/taskService";
import { carryTakenOverReview } from "./takeoverCarry";

fakeCrewTimersEachTest();

// INA-320: finishing progress cannot substitute for an untested required check.
it("keeps a saved part's outcome keyed to the submitted choice and owning run", async () => {
  const choice = (value: string) => [{ name: "presentation", values: [value], changed: true }];
  const menu = "Keep the sign-in out of the menu while verification is pending.";
  const dialog = "Explain the verification requirement in the account dialog.";
  const declarations = [
    { id: "guard-unverified", goalQuote: GUARD.goal },
    { id: "hide-pending-menu", goalQuote: menu },
    { id: "explain-verification", goalQuote: dialog },
  ];
  const h = await savedPlanBuild(
    {
      parts: [{ ...GUARD, goal: [GUARD.goal, menu, dialog].join(" "), outcomes: declarations }],
      required_actions: [],
    },
    undefined,
    choice("wide"),
  );
  expect(h.tasks.get(h.build.id)).toMatchObject({ startPolicy: "on-request" });
  expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer?.chain?.filed).toBeUndefined();
  expect(h.tasks.starts.startAttemptOf(h.build.id)).toBeUndefined();
  h.supervisor.cards.addMessage(
    h.plan.id,
    "captain",
    "Use compact presentation.",
    undefined,
    choice("compact"),
  );
  h.supervisor.hostOps.runTaskOp(h.build.id, "start-task");
  await tick();
  const started = h.supervisor.startPlan(h.taskId);
  if ("refused" in started) throw new Error(started.refused);
  expect(started.filed.map(({ id }) => id)).toEqual([GUARD.id]);
  const filedTask = started.filed[0]?.task;
  if (!filedTask) throw new Error("Expected a filed change part");
  const taskId = filedTask.id;
  const outcomes = () => {
    const record = h.tasks.get(taskId);
    if (!record) throw new Error("Expected the filed task record");
    return h.tasks.delivery.outcomes(record);
  };
  const first = outcomes();
  if (!first) throw new Error("Expected the outcome declaration on the filed task");
  expect(first?.source).toMatchObject({
    taskId: h.taskId,
    cardId: h.plan.id,
    partId: GUARD.id,
  });
  expect(first.items).toEqual(
    declarations.map((item) => ({
      ...item,
      needsReconciliation: false,
      status: "not-tested",
      checks: [],
    })),
  );
  expect(h.tasks.starts.startAttemptOf(h.build.id)).toBeUndefined();
  const dispatch = await h.supervisor.starts.startQueuedNow(filedTask.key);
  expect(dispatch).toContain(filedTask.key);
  const again = h.supervisor.startPlan(h.taskId);
  if ("refused" in again) throw new Error(again.refused);
  expect(again.filed.map(({ task }) => task.id)).toEqual([taskId]);
  await vi.waitFor(() =>
    expect(h.tasks.timeline(taskId).some(({ kind }) => kind === "briefed")).toBe(true),
  );
  const pinned = h.tasks.timeline(taskId).filter(({ kind }) => kind === "briefed");
  expect(pinned).toHaveLength(1);
  const receipt = pinned[0];
  if (!receipt) throw new Error("Expected the part's pinned brief");
  const brief = h.tasks.servedBrief(receipt);
  expect(brief).toContain('presentation: "compact"');
  expect(brief).toContain('"id":"guard-unverified"');
  expect(brief).toContain("plan a Google sign-in for Gemini plans");
  expect(queryTasks(h.tasks, { key: filedTask.key }).rows[0]?.outcomes).toEqual(first);
  const head = "1".repeat(40);
  h.tasks.delivery.recordChangeEvidence(taskId, { validationHead: head });
  const scenario = {
    id: "unverified",
    source: GUARD.goal,
    importance: "required" as const,
    action: "Open an unverified provider's sign-in",
    expected: "The sign-in is not offered.",
    adverse: "The unverified sign-in is offered.",
    environment: "Isolated task records",
    signal: "The filed part preserves the guard",
    boundary: "Filed task record",
  };
  const keyedCheck = {
    ...scenario,
    id: "unverified-by-key",
    action: "Read the saved sign-in guard by task key",
    signal: "The keyed task record preserves the guard",
  };
  const link = {
    outcomeId: "guard-unverified",
    sourceToken: first.sourceToken,
    scenarioIds: [scenario.id, keyedCheck.id],
  };
  const plan = {
    kind: "plan" as const,
    reason: "Check the filed guard.",
    previousRevision: 0,
    scenarios: [scenario, keyedCheck],
  };
  expect(() =>
    h.tasks.delivery.recordLiveValidation(
      taskId,
      {
        ...plan,
        outcomeLinks: [{ ...link, scenarioIds: ["not-in-plan"] }],
      },
      { head },
    ),
  ).toThrow(/not-in-plan is absent/);
  h.tasks.delivery.recordLiveValidation(taskId, { ...plan, outcomeLinks: [link] }, { head });
  const dir = crewmateCardPicturesDir(h.paths, taskId);
  const worktree = scratchDir("infinitary-outcome-proof-");
  const keyed = queryTasks(h.tasks, { key: filedTask.key }).rows[0]?.outcomes?.items[0];
  if (!keyed) throw new Error("Expected the filed guard in the keyed read");
  writeFileSync(join(worktree, "filed.json"), JSON.stringify({ intent: filedTask.intent, keyed }));
  const proofDir = (id: string) => crewmateCardPicturesDir(h.paths, id);
  h.tasks.delivery.readOutcomeEvidenceWith((id, item) =>
    keptValidationEvidenceAvailable(item, proofDir(id), id),
  );
  const run = await keepValidationEvidence(
    {
      kind: "run",
      id: "filed-guard",
      head,
      scenarioRevision: 1,
      completion: "complete",
      verdict: "go",
      reason: "The guard is recorded on the filed task.",
      observations: [
        {
          scenario: scenario.id,
          result: "pass",
          actual: GUARD.goal,
          live: true,
          evidence: ["filed"],
          standIns: [],
          unproven: [],
          attempted: [],
        },
        {
          scenario: keyedCheck.id,
          result: "pass",
          actual: keyed.goalQuote,
          live: true,
          evidence: ["filed"],
          standIns: [],
          unproven: [],
          attempted: [],
        },
      ],
      evidence: [{ id: "filed", path: "filed.json", description: "Filed task intent" }],
    },
    { taskId, worktree, dir },
  );
  if (run.kind !== "run") throw new Error("Expected retained run evidence");
  const firstObservation = run.observations[0];
  if (!firstObservation || !("result" in firstObservation))
    throw new Error("Expected the executed check");
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      ...run,
      id: "filed-guard-incomplete",
      verdict: "inconclusive",
      reason: "The keyed read is not included yet.",
      observations: [
        firstObservation,
        {
          scenario: keyedCheck.id,
          result: "untested",
          reason: "The keyed reading has not been entered.",
          actual: "Only the filed task reading is recorded in this run.",
          live: false,
          evidence: [],
          standIns: [],
          unproven: ["The keyed task record preserves the guard"],
          attempted: ["Read the original task"],
        },
      ],
    },
    { head },
  );
  expect(outcomes()?.items[0]).toMatchObject({
    status: "not-tested",
    checks: [{ status: "observed" }, { id: keyedCheck.id, status: "not-tested" }],
  });
  h.tasks.noteProgress(taskId, "The planned sign-in changes are done.", "crewmate", [
    { label: "Add the sign-in guard", short: "Guard", state: "done" },
  ]);
  expect(outcomes()?.items[0]?.status).toBe("not-tested");
  h.tasks.delivery.recordLiveValidation(taskId, run, { head });
  expect(outcomes()?.items[0]).toMatchObject({
    status: "observed",
    checks: [
      {
        evidence: [
          {
            id: "filed",
            taskId,
            runRevision: 2,
            available: true,
          },
        ],
      },
      { id: keyedCheck.id, status: "observed" },
    ],
  });
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      kind: "review",
      head,
      revision: 2,
      code: "clear",
      coverage: "complete",
      coverageReason: "The filed intent was read.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "The kept intent shows the guard.",
    },
    {
      head,
      reviewer: "fixture-reviewer",
      assignment: { head, revision: 2, scenarioRevision: 1, effects: [] },
    },
  );
  expect(outcomes()?.items[0]?.status).toBe("verified");
  const file = run.evidence[0];
  if (!file) throw new Error("Expected retained evidence");
  const keptPath = join(dir, file.file);
  const originalBytes = readFileSync(keptPath);
  try {
    const changedBytes = Buffer.from(originalBytes);
    changedBytes[0] = 32;
    writeFileSync(keptPath, changedBytes);
    expect(outcomes()?.items[0]).toMatchObject({
      status: "not-tested",
      checks: [{ evidence: [{ available: false }] }, { evidence: [{ available: false }] }],
    });
  } finally {
    writeFileSync(keptPath, originalBytes);
  }
  const newer = "2".repeat(40);
  const stored = h.tasks.get(taskId);
  if (!stored) throw new Error("Expected the filed task before changing heads");
  expect(h.tasks.delivery.outcomes(stored, newer)?.items[0]?.status).toBe("stale");
  expect(h.tasks.delivery.outcomes(stored)?.items[0]?.status).toBe("verified");
  h.tasks.delivery.recordChangeEvidence(taskId, { localTip: { head: newer, at: 10 } });
  expect(outcomes()?.items[0]?.status).toBe("stale");
  const equivalent = "3".repeat(40);
  h.tasks.delivery.recordChangeEvidence(taskId, {
    localTip: { head: equivalent, at: 11 },
    versionTrees: { [head]: head, [equivalent]: head },
    versionReadings: { [head]: GUARD.goal, [equivalent]: GUARD.goal },
  });
  expect(outcomes()?.items[0]?.status).toBe("verified");
  h.tasks.delivery.recordChangeEvidence(taskId, { localTip: { head: newer, at: 12 } });
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      kind: "review",
      head: newer,
      revision: 2,
      code: "clear",
      coverage: "complete",
      coverageReason: "The change at this head does not reach the checks.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "The recorded run still covers this head.",
    },
    {
      head: newer,
      reviewer: "fixture-reviewer",
      assignment: { head: newer, revision: 2, scenarioRevision: 1, effects: [] },
    },
  );
  expect(outcomes()?.items[0]?.status).toBe("verified");
  h.tasks.delivery.recordChangeEvidence(taskId, { localTip: { head, at: 13 } });
  expect(outcomes()?.items[0]?.status).toBe("verified");
  const archive = parseTaskExport(exportTaskRecords(h.tasks));
  const archivedDb = freshDatabase();
  try {
    const imported = new TaskService({ db: archivedDb, strict: true });
    imported.archive.importRecords(archive);
    const restored = imported.get(taskId);
    if (!restored) throw new Error("Expected the filed part in the archive");
    expect(restored.delivery?.archivedOutcomes?.bindings).toEqual([{ revision: 1, links: [link] }]);
    const archivedRead = queryTasks(imported, { key: filedTask.key }).rows[0]?.outcomes;
    expect(archivedRead?.sourceToken).toBe(first.sourceToken);
    expect(archivedRead?.items.map(({ id }) => id)).toEqual(declarations.map(({ id }) => id));
    expect(archivedRead?.items[0]).toMatchObject({
      id: link.outcomeId,
      status: "stale",
      checks: [
        { evidence: [{ id: "filed", available: false }] },
        { evidence: [{ id: "filed", available: false }] },
      ],
    });
    expect(restored.delivery?.liveValidation).toBeUndefined();
  } finally {
    archivedDb.close();
  }
  const takeover = seedTask(h.tasks, {
    id: "outcome-takeover",
    title: "Take over the sign-in guard",
    status: "idle",
    ...(filedTask.intent ? { intent: filedTask.intent } : {}),
  });
  h.tasks.graph.link(taskId, takeover.id, "replaced-by", "firstmate");
  const replacementOutcomes = () => {
    const replacement = h.tasks.get(takeover.id);
    if (!replacement) throw new Error("Expected the takeover task");
    return h.tasks.delivery.outcomes(replacement);
  };
  expect(replacementOutcomes()?.items[0]).toMatchObject({
    id: "guard-unverified",
    status: "not-tested",
  });
  seedDelivery(h.tasks, taskId, { reviewVerdict: "pass", reviewSha: head });
  expect(
    carryTakenOverReview({ tasks: h.tasks, taskId: takeover.id, head, proofDir }),
  ).toMatchObject({ proof: true });
  expect(replacementOutcomes()?.items[0]).toMatchObject({
    status: "verified",
    checks: [
      {
        evidence: [
          {
            id: "filed",
            taskId: takeover.id,
            runRevision: 2,
            available: true,
          },
        ],
      },
      { id: keyedCheck.id, status: "verified" },
    ],
  });
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      ...plan,
      previousRevision: 1,
      scenarios: [{ ...scenario, observedBy: "The saved guard reader" }, keyedCheck],
      outcomeLinks: [link],
    },
    { head },
  );
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      kind: "run",
      id: "observer-guard",
      head,
      scenarioRevision: 2,
      completion: "complete",
      verdict: "go",
      reason: "Only the reader changed, not either check's claim.",
      observations: [
        { scenario: scenario.id, carriedFrom: 2 },
        { scenario: keyedCheck.id, carriedFrom: 2 },
      ],
      evidence: [],
    },
    { head },
  );
  expect(outcomes()?.items[0]).toMatchObject({
    status: "observed",
    checks: [
      { status: "observed", evidence: [{ runRevision: 2 }] },
      { status: "observed", evidence: [{ runRevision: 2 }] },
    ],
  });
  h.supervisor.cards.addMessage(
    h.plan.id,
    "captain",
    "Keep compact presentation, and do not offer sign-in from the menu either.",
  );
  expect(outcomes()?.sourceToken).not.toBe(first?.sourceToken);
  expect(outcomes()?.items[0]).toMatchObject({
    status: "stale",
    checks: [{ evidence: [{ runRevision: 2 }] }, { evidence: [{ runRevision: 2 }] }],
  });
  expect(() =>
    h.tasks.delivery.recordLiveValidation(
      taskId,
      {
        ...plan,
        previousRevision: 2,
        outcomeLinks: [link],
      },
      { head },
    ),
  ).toThrow(/stale source token/);
  const corrected = outcomes();
  if (!corrected) throw new Error("Expected the corrected source token");
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      ...plan,
      previousRevision: 2,
      outcomeLinks: [{ ...link, sourceToken: corrected.sourceToken }],
    },
    { head },
  );
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      kind: "run",
      id: "rebound-guard",
      head,
      scenarioRevision: 3,
      completion: "complete",
      verdict: "go",
      reason: "Carry the unchanged scenario from the earlier plan revision.",
      observations: [
        { scenario: scenario.id, carriedFrom: 2 },
        { scenario: keyedCheck.id, carriedFrom: 2 },
      ],
      evidence: [],
    },
    { head },
  );
  expect(outcomes()?.items[0]).toMatchObject({
    status: "stale",
    checks: [
      { evidence: [{ taskId, runRevision: 2 }] },
      { evidence: [{ taskId, runRevision: 2 }] },
    ],
  });
  const menuCheck = {
    ...scenario,
    action: "Inspect the pending sign-in menu",
  };
  h.tasks.delivery.recordLiveValidation(
    taskId,
    {
      ...plan,
      previousRevision: 3,
      scenarios: [menuCheck],
      outcomeLinks: [{ ...link, sourceToken: corrected.sourceToken, scenarioIds: [menuCheck.id] }],
    },
    { head },
  );
  expect(outcomes()?.items[0]).toMatchObject({
    status: "not-tested",
    checks: [
      {
        id: menuCheck.id,
        action: menuCheck.action,
        current: true,
        status: "not-tested",
        evidence: [],
      },
      {
        id: scenario.id,
        action: scenario.action,
        current: false,
        status: "stale",
        evidence: [{ runRevision: 2 }],
      },
      { id: keyedCheck.id, current: false, status: "stale", evidence: [{ runRevision: 2 }] },
    ],
  });

  h.tasks.delivery.recordLiveValidation(
    taskId,
    { ...plan, previousRevision: 4, scenarios: [menuCheck] },
    { head },
  );
  expect(outcomes()?.items[0]).toMatchObject({
    status: "not-tested",
    checks: [
      { id: scenario.id, current: false, status: "stale", evidence: [{ runRevision: 2 }] },
      { id: keyedCheck.id, current: false, status: "stale", evidence: [{ runRevision: 2 }] },
    ],
  });
});
