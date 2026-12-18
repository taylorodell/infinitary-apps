/**
 * @journey-area src/core/tasks/taskOutcomes.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appPathsFor, crewmateCardPicturesDir } from "../../../src/core/paths";
import { keepValidationEvidence } from "../../../src/core/pi/validationEvidence";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { scratchDir } from "../../helpers/scratchDirs";
import { seedDelivery } from "../../helpers/taskDelivery";
import { seedRepo } from "../githubStub";

export async function seedOutcomeRecord() {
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
  const reopenedSourceToken = restored.delivery.outcomes(reopenedTask)?.sourceToken;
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
  return {
    userDataDir,
    homeDir,
    env,
    task,
    goal,
    scenario,
    note,
    reopenedSourceToken,
    sourceToken: outcome.sourceToken,
  };
}
