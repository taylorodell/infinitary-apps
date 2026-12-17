import { setImmediate } from "node:timers/promises";
import { vi } from "vitest";
import type { Core } from "../../src/core";
import { DevicePairing } from "../../src/core/devices/pairing";
import { configureGitSignIn } from "../../src/core/hostEnv";
import { ServedModels } from "../../src/core/models/servedModels";
import { CrewWatch } from "../../src/core/orchestrator/crewWatch";
import { InPlaceWork } from "../../src/core/orchestrator/inPlaceWork";
import { PersonalExtensions } from "../../src/core/personal/personalExtensions";
import { AccountVault } from "../../src/core/pi/accountVault";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { QuotaService } from "../../src/core/quota/quotaService";
import { ClosedTaskFiles } from "../../src/core/tasks/closedTaskFiles";
import { KeptFilesElsewhere } from "../../src/core/tasks/keptFilesElsewhere";
import { KeptWorkingFiles } from "../../src/core/tasks/keptWorkingFiles";
import { TaskTempFiles } from "../../src/core/tasks/taskTemp";

type Step = () => void | Promise<void>;

// Boot and invitations start these reads without awaiting them. Observe the
// real calls so their listeners finish against the record that started them.
export function trackCoreShutdown() {
  const reads = [
    vi.spyOn(CrewWatch.prototype, "reconcileFleetHygiene"),
    vi.spyOn(InPlaceWork.prototype, "checkFoldersAtStart"),
    vi.spyOn(AccountVault.prototype, "sweepLiveness"),
    vi.spyOn(ServedModels.prototype, "refreshAll"),
    vi.spyOn(QuotaService.prototype, "refresh"),
    vi.spyOn(DevicePairing.prototype, "checkFirewall"),
    vi.spyOn(PersonalExtensions.prototype, "setEnabled"),
    // File sweeps can write a task note after asynchronous removal or handoff.
    vi.spyOn(TaskTempFiles.prototype, "sweep"),
    vi.spyOn(ClosedTaskFiles.prototype, "sweep"),
    vi.spyOn(KeptWorkingFiles.prototype, "sweep"),
    vi.spyOn(KeptFilesElsewhere.prototype, "sweep"),
  ];
  async function drainReads(): Promise<void> {
    const failures: unknown[] = [];
    do {
      const pending = reads.flatMap((read) => read.mock.results.map((result) => result.value));
      for (const read of reads) read.mockClear();
      for (const result of await Promise.allSettled(pending)) {
        if (result.status === "rejected") failures.push(result.reason);
      }
      // The account sweep's catch, await and then can start a catalog read
      // after this batch settles. Let the microtask queue drain before checking.
      await setImmediate();
    } while (reads.some((read) => read.mock.results.length > 0));
    if (failures.length) throw new AggregateError(failures, "Background boot reads failed");
  }

  async function dispose(
    core: Core | undefined,
    { before = [], after = [] }: { before?: Step[]; after?: Step[] } = {},
  ): Promise<void> {
    // A failed shutdown step must not leave other readers running or skip a
    // writer's close. Windows cannot unlink either database while it is open.
    const failures: unknown[] = [];
    for (const step of [
      ...before,
      () => core?.dispose(),
      // A dropped task can still be resetting its working copy or removing its trash.
      () => core?.services.workspace.poolSettled(),
      drainReads,
      // File sweeps can enqueue a trash deletion as they finish.
      () => core?.services.workspace.deletionsSettled(),
      catalogRefreshesSettled,
      // A final quota reading can queue another card broadcast after the
      // supervisor stops. Cancel its snapshot before closing the record.
      () => core?.services.supervisor.cards.dispose(),
      // The next boot builds child environments before it installs its own Git
      // host lookup. Detach this one before closing the record it reads.
      () => configureGitSignIn(undefined),
      () => core?.services.knowledge?.close(),
      () => core?.services.recordDatabase.close(),
      ...after,
    ]) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Boot cleanup failed");
  }

  return {
    dispose,
    drainReads,
    restore() {
      for (const read of reads) read.mockRestore();
    },
  };
}
