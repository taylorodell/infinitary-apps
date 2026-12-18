import { createHash } from "node:crypto";
import { type CardAnswer, cardAnswersSchema } from "@shared/cardAnswers";
import {
  acceptedValidation,
  demonstrated,
  gapPermission,
  latestValidationRun,
  observationEvidence,
  sameScenario,
  type ValidationEvidence,
  type ValidationOutcomeLink,
  type ValidationScenario,
} from "@shared/liveValidation";
import { isAnswerPart, uniqueGoalQuote } from "@shared/planParts";
import type { ArchivedOutcomeFacts, OutcomeStatus, TaskOutcomes } from "@shared/taskOutcomes";
import { sameFilesOf } from "../orchestrator/reviewCarry";
import type { CardStore } from "../storage/cardStore";
import type { TaskRecord } from "../storage/taskRecords";
import { sameWorkLineage } from "./alreadyAllowed";
import { resolvePlan } from "./planChain";
import type { TaskService } from "./taskService";

export function currentPlanAnswers(
  cards: Pick<CardStore, "observations">,
  cardId: string,
  fallback: CardAnswer[] | undefined,
): CardAnswer[] | undefined {
  return (
    cards
      .observations(cardId)
      .flatMap((event) => {
        if (event.actor !== "captain" || (event.kind !== "action" && event.kind !== "message_ref"))
          return [];
        const parsed = cardAnswersSchema.safeParse(
          (event.payload as { answers?: unknown }).answers,
        );
        return parsed.success ? [parsed.data] : [];
      })
      .at(-1) ?? fallback
  );
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

function filedPart(tasks: TaskService, owner: TaskRecord) {
  const plan = owner.shape?.basis ? tasks.resolve(owner.shape.basis) : undefined;
  const offer = plan?.delivery?.requiredActionOffer;
  const chain = offer?.chain;
  const filed = chain?.filed;
  const part = filed?.parts.find((entry) => filed.tasks[entry.id] === owner.id);
  const declared = chain?.parts.find((entry) => entry.id === part?.id);
  if (plan && offer && chain && filed && part && declared?.outcomes?.length && !isAnswerPart(part))
    return { plan, offer, chain, filed, part, declared, owner };
  return undefined;
}

function filedOwner(tasks: TaskService, task: TaskRecord) {
  const direct = filedPart(tasks, task);
  if (direct) return direct;
  const sources = sameWorkLineage(tasks, task)
    .slice(1)
    .flatMap((earlier) => {
      const source = filedPart(tasks, earlier);
      return source ? [source] : [];
    });
  return sources.length === 1 ? sources[0] : undefined;
}

export function outcomeLinkRefusal(
  outcomes:
    | (Pick<TaskOutcomes, "sourceToken"> & {
        items: Pick<TaskOutcomes["items"][number], "id" | "needsReconciliation">[];
      })
    | undefined,
  links: readonly ValidationOutcomeLink[],
  scenarios: readonly ValidationScenario[],
): string | undefined {
  const seen = new Set<string>();
  const scenarioIds = new Set(scenarios.map(({ id }) => id));
  for (const link of links) {
    const outcome = outcomes?.items.find(({ id }) => id === link.outcomeId);
    if (!outcome)
      // i18n-exempt: served as a report tool refusal.
      return `Outcome ${link.outcomeId} is not declared for this filed part. Read this task by key.`;
    if (outcome.needsReconciliation)
      // i18n-exempt: served as a report tool refusal.
      return `Outcome ${link.outcomeId} no longer quotes the filed scope uniquely. Reconcile it through the source plan or task scope.`;
    if (link.sourceToken !== outcomes?.sourceToken)
      // i18n-exempt: served as a report tool refusal.
      return `Outcome ${link.outcomeId} has a stale source token. Re-read this task by key before linking checks.`;
    // i18n-exempt: served as a report tool refusal.
    if (seen.has(link.outcomeId)) return `Link outcome ${link.outcomeId} once per plan revision.`;
    seen.add(link.outcomeId);
    if (new Set(link.scenarioIds).size !== link.scenarioIds.length)
      // i18n-exempt: served as a report tool refusal.
      return `Link each scenario only once for outcome ${link.outcomeId}.`;
    const unknown = link.scenarioIds.find((id) => !scenarioIds.has(id));
    if (unknown)
      // i18n-exempt: served as a report tool refusal.
      return `Link outcome ${link.outcomeId} only to scenarios in this revision; ${unknown} is absent.`;
  }
  return undefined;
}

type EvidenceAvailable = (taskId: string, item: ValidationEvidence) => boolean;

export function outcomeWorkHead(delivery: TaskRecord["delivery"]): string | undefined {
  const pushed = delivery?.headSha;
  const ahead = delivery?.unpushed;
  return (
    delivery?.localTip?.head ??
    (ahead && (!pushed || ahead.pushed === pushed) ? ahead.head : undefined) ??
    pushed ??
    delivery?.validationHead ??
    (delivery?.reviewFrom?.proof ? delivery.reviewSha : undefined)
  );
}

type OutcomeCards = Pick<CardStore, "observations" | "resolutionOf" | "messages">;

export function readOutcomeSource(tasks: TaskService, cards: OutcomeCards, task: TaskRecord) {
  const source = filedOwner(tasks, task);
  if (!source) return undefined;
  const { plan, offer, chain, filed, part, declared, owner } = source;
  const resolution = cards.resolutionOf(offer.cardId);
  const current = currentPlanAnswers(cards, offer.cardId, resolution?.answers);
  const steps = filed.declaredSteps ?? offer.actions;
  const applied = resolvePlan(chain, steps, filed.changes, current ?? []);
  const currentPart =
    "refused" in applied ? undefined : applied.parts.find(({ id }) => id === part.id);
  const filingConflict = !currentPart || stable(currentPart) !== stable(part);
  const scope = task.intent ?? owner.intent;
  const currentGoal = task.goal ?? scope?.goal ?? "";
  const outcomes = declared.outcomes ?? [];
  const sourceToken = createHash("sha256")
    .update(
      stable({
        source: { planId: plan.id, cardId: offer.cardId },
        scope: { intent: scope, goal: currentGoal },
        part: { ...part, outcomes: [...outcomes].sort((a, b) => a.id.localeCompare(b.id)) },
        applied: filed.changes.filter(({ id }) => id === part.id),
        request: plan.intent,
        approval: {
          action: resolution?.action,
          body: resolution?.offer?.body ?? resolution?.card.body,
          choice: (resolution?.offer ?? resolution?.card)?.actions.find(
            ({ id }) => id === resolution?.action,
          )?.label,
          notes: resolution?.carried?.notes?.map(({ comment, excerpt }) => ({ comment, excerpt })),
        },
        filedParts: filed.parts,
        filedSteps: steps,
        thread: cards.messages(offer.cardId).flatMap((message) =>
          message.who === "captain" && (message.text.trim() || message.notes?.length)
            ? [
                {
                  text: message.text,
                  notes: message.notes?.map(({ comment, excerpt }) => ({ comment, excerpt })),
                },
              ]
            : [],
        ),
        answers: current
          ?.map(({ name, values, json, written, skipped }) => ({
            name,
            values,
            json,
            written,
            skipped,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }),
    )
    .digest("hex");
  return {
    source: { taskId: plan.id, key: plan.key || plan.id, cardId: offer.cardId, partId: part.id },
    sourceToken,
    filingConflict,
    items: outcomes.map(({ id, goalQuote }) => ({
      id,
      goalQuote,
      needsReconciliation:
        !uniqueGoalQuote(part.goal, goalQuote) || !uniqueGoalQuote(currentGoal, goalQuote),
    })),
  };
}

export function readTaskOutcomes(
  tasks: TaskService,
  cards: OutcomeCards,
  task: TaskRecord,
  available?: EvidenceAvailable,
  assignedHead?: string,
): TaskOutcomes | undefined {
  const source = readOutcomeSource(tasks, cards, task);
  if (!source) return readArchivedOutcomes(task.delivery?.archivedOutcomes);
  const { sourceToken, filingConflict } = source;
  const state = task.delivery?.liveValidation;
  const latest = latestValidationRun(state);
  const head = assignedHead ?? outcomeWorkHead(task.delivery);
  const availability = new Map<string, boolean>();
  const sameFiles = sameFilesOf(task.delivery);
  const accepted = acceptedValidation(state, head, sameFiles).ready;
  const plans = state?.plans ?? [];
  function linkAt(revision: number | undefined, id: string) {
    return plans
      .find((entry) => entry.revision === revision)
      ?.outcomeLinks?.find((link) => link.outcomeId === id);
  }
  return {
    ...source,
    items: source.items.map(({ id, goalQuote, needsReconciliation }) => {
      const currentLink = linkAt(state?.scenarioRevision, id);
      const currentIds = new Set(currentLink?.scenarioIds ?? []);
      const historicalRuns = new Map<string, NonNullable<typeof latest>>();
      for (const run of state?.runs ?? []) {
        const linked = linkAt(run.scenarioRevision, id)?.scenarioIds ?? [];
        for (const scenarioId of linked) {
          if (run.observations.some(({ scenario }) => scenario === scenarioId))
            historicalRuns.set(scenarioId, run);
        }
      }
      const byScenario = (scenarioId: string, revision: number | undefined) =>
        plans
          .find((plan) => plan.revision === revision)
          ?.scenarios.find(({ id }) => id === scenarioId);
      const checkRows = [...currentIds].map((scenarioId) => {
        const run = historicalRuns.get(scenarioId);
        const scenario = state?.scenarios.find(({ id }) => id === scenarioId);
        const historical = byScenario(scenarioId, run?.scenarioRevision);
        const sameClaim = Boolean(scenario && historical && sameScenario(scenario, historical));
        return { scenarioId, scenario, run: sameClaim ? run : undefined };
      });
      const history = [...historicalRuns].flatMap(([scenarioId, run]) =>
        checkRows.some((row) => row.scenarioId === scenarioId && row.run === run)
          ? []
          : [{ scenarioId, scenario: undefined, run }],
      );
      const checks: TaskOutcomes["items"][number]["checks"] = [...checkRows, ...history].map(
        ({ scenarioId, scenario, run }) => {
          const isCurrent = Boolean(scenario);
          const historical = byScenario(scenarioId, run?.scenarioRevision);
          const observation = run?.observations.find(
            (candidate) => candidate.scenario === scenarioId,
          );
          const home = observation?.carriedFrom ?? run?.revision;
          const ownerRun = state?.runs.find(({ revision }) => revision === home);
          const origin = ownerRun?.scenarioRevision;
          const continuous =
            currentLink &&
            origin !== undefined &&
            linkAt(origin, id) &&
            run &&
            plans
              .filter(({ revision }) => revision >= origin && revision <= run.scenarioRevision)
              .every(({ outcomeLinks }) => {
                const binding = outcomeLinks?.find((entry) => entry.outcomeId === id);
                return (
                  binding?.sourceToken === sourceToken &&
                  binding.scenarioIds.length === currentLink.scenarioIds.length &&
                  currentLink.scenarioIds.every((id) => binding.scenarioIds.includes(id))
                );
              });
          const evidence = observationEvidence(state, run, observation).map((item) => {
            const key = `${home}:${item.id}`;
            let present = availability.get(key);
            if (present === undefined) {
              present = available?.(task.id, item) ?? false;
              availability.set(key, present);
            }
            return {
              id: item.id,
              description: item.description,
              taskId: task.id,
              runRevision: home ?? 0,
              available: present,
            };
          });
          const stale =
            needsReconciliation ||
            filingConflict ||
            !isCurrent ||
            (Boolean(run) && currentLink?.sourceToken !== sourceToken) ||
            Boolean(
              run &&
                (run.scenarioRevision !== state?.scenarioRevision ||
                  !scenario ||
                  !head ||
                  (!sameFiles(run.head, head) && !accepted) ||
                  !continuous),
            );
          const proof =
            run?.completion === "complete" &&
            run.verdict !== "no-surface" &&
            observation &&
            demonstrated(observation) &&
            evidence.length === observation.evidence.length &&
            evidence.length > 0 &&
            evidence.every((item) => item.available);
          const status: OutcomeStatus = stale
            ? "stale"
            : observation?.result === "fail"
              ? "failed"
              : state &&
                  scenario &&
                  observation?.result === "untested" &&
                  gapPermission(state, scenario, observation)
                ? "accepted-gap"
                : proof
                  ? accepted
                    ? "verified"
                    : "observed"
                  : "not-tested";
          return {
            id: scenarioId,
            action: (scenario ?? historical)?.action ?? scenarioId,
            current: isCurrent,
            required: (scenario ?? historical)?.importance !== "supplementary",
            status,
            ...(observation ? { reason: observation.reason ?? observation.actual } : {}),
            evidence,
          };
        },
      );
      const relevant = checks.filter((check) => check.current);
      const required = relevant.filter((check) => check.required);
      const has = (status: OutcomeStatus) => relevant.some((check) => check.status === status);
      const status: OutcomeStatus =
        needsReconciliation || filingConflict
          ? "stale"
          : has("failed")
            ? "failed"
            : has("stale") || (!relevant.length && checks.length)
              ? "stale"
              : !required.length || required.some((check) => check.status === "not-tested")
                ? "not-tested"
                : required.some((check) => check.status === "accepted-gap")
                  ? "accepted-gap"
                  : required.every((check) => check.status === "verified")
                    ? "verified"
                    : "observed";
      return { id, goalQuote, needsReconciliation, status, checks };
    }),
  };
}

export function archiveOutcomeFacts(
  task: TaskRecord,
  outcomes: TaskOutcomes | undefined,
): ArchivedOutcomeFacts | undefined {
  if (task.delivery?.archivedOutcomes) return task.delivery.archivedOutcomes;
  if (!outcomes) return undefined;
  return {
    ...outcomes,
    items: outcomes.items.map(({ status: _status, checks, ...item }) => ({
      ...item,
      checks: checks.map(({ status: _status, evidence, ...check }) => ({
        ...check,
        evidence: evidence.map(({ available: _available, ...ref }) => ref),
      })),
    })),
    bindings: (task.delivery?.liveValidation?.plans ?? []).flatMap(({ revision, outcomeLinks }) =>
      outcomeLinks?.length ? [{ revision, links: outcomeLinks }] : [],
    ),
  };
}

function readArchivedOutcomes(
  archived: ArchivedOutcomeFacts | undefined,
): TaskOutcomes | undefined {
  if (!archived) return undefined;
  const { bindings: _bindings, items, ...source } = archived;
  return {
    ...source,
    items: items.map(({ checks, ...item }) => ({
      ...item,
      status:
        item.needsReconciliation || checks.some((check) => check.evidence.length)
          ? "stale"
          : "not-tested",
      checks: checks.map(({ evidence, ...check }) => ({
        ...check,
        status: evidence.length ? "stale" : "not-tested",
        evidence: evidence.map((ref) => ({ ...ref, available: false })),
      })),
    })),
  };
}
