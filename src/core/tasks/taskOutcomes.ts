import { createHash } from "node:crypto";
import { type CardAnswer, cardAnswersSchema } from "@shared/cardAnswers";
import {
  acceptedValidation,
  demonstrated,
  gapPermission,
  latestValidationRun,
  observationEvidence,
  type ValidationEvidence,
  type ValidationOutcomeLink,
  type ValidationScenario,
} from "@shared/liveValidation";
import { isAnswerPart, uniqueGoalQuote } from "@shared/planParts";
import type { OutcomeStatus, TaskOutcomes } from "@shared/taskOutcomes";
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
  outcomes: TaskOutcomes | undefined,
  links: readonly ValidationOutcomeLink[],
  scenarios: readonly ValidationScenario[],
): string | undefined {
  const seen = new Set<string>();
  const scenarioIds = new Set(scenarios.map(({ id }) => id));
  for (const link of links) {
    const outcome = outcomes?.items.find(({ id }) => id === link.outcomeId);
    // i18n-exempt: these refusals guide the builder's next typed report.
    if (!outcome)
      return `Outcome ${link.outcomeId} is not declared for this filed part. Read this task by key.`;
    if (outcome.needsReconciliation)
      return `Outcome ${link.outcomeId} no longer quotes the filed scope uniquely. Reconcile it through the source plan or task scope.`;
    if (link.sourceToken !== outcomes?.sourceToken)
      return `Outcome ${link.outcomeId} has a stale source token. Re-read this task by key before linking checks.`;
    if (seen.has(link.outcomeId)) return `Link outcome ${link.outcomeId} once per plan revision.`;
    seen.add(link.outcomeId);
    if (new Set(link.scenarioIds).size !== link.scenarioIds.length)
      return `Link each scenario only once for outcome ${link.outcomeId}.`;
    const unknown = link.scenarioIds.find((id) => !scenarioIds.has(id));
    if (unknown)
      return `Link outcome ${link.outcomeId} only to scenarios in this revision; ${unknown} is absent.`;
  }
  return undefined;
}

type EvidenceAvailable = (taskId: string, item: ValidationEvidence) => boolean;

export function readTaskOutcomes(
  tasks: TaskService,
  cards: Pick<CardStore, "observations" | "resolutionOf">,
  task: TaskRecord,
  available?: EvidenceAvailable,
): TaskOutcomes | undefined {
  const source = filedOwner(tasks, task);
  if (!source) return undefined;
  const { plan, offer, chain, filed, part, declared, owner } = source;
  const resolution = cards.resolutionOf(offer.cardId);
  const current = currentPlanAnswers(cards, offer.cardId, resolution?.answers);
  const applied = resolvePlan(chain, offer.actions, filed.changes, current ?? []);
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
        action: resolution?.action,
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

  const state = task.delivery?.liveValidation;
  const latest = latestValidationRun(state);
  const delivery = task.delivery;
  const head =
    delivery?.headSha ??
    delivery?.validationHead ??
    (delivery?.reviewFrom?.proof ? delivery.reviewSha : undefined);
  const sameFiles = sameFilesOf(task.delivery);
  const accepted = acceptedValidation(state, head, sameFiles).ready;
  const plans = state?.plans ?? [];
  function linkAt(revision: number | undefined, id: string) {
    return plans
      .find((entry) => entry.revision === revision)
      ?.outcomeLinks?.find((link) => link.outcomeId === id);
  }
  return {
    source: { taskId: plan.id, key: plan.key || plan.id, cardId: offer.cardId, partId: part.id },
    sourceToken,
    filingConflict,
    items: outcomes.map(({ id, goalQuote }) => {
      const needsReconciliation =
        !uniqueGoalQuote(part.goal, goalQuote) || !uniqueGoalQuote(currentGoal, goalQuote);
      const currentLink = linkAt(state?.scenarioRevision, id);
      const priorRun = state?.runs.findLast((run) => Boolean(linkAt(run.scenarioRevision, id)));
      const link = currentLink ?? linkAt(priorRun?.scenarioRevision, id);
      const checks: TaskOutcomes["items"][number]["checks"] = (link?.scenarioIds ?? []).map(
        (scenarioId) => {
          const run =
            latest?.scenarioRevision === state?.scenarioRevision && currentLink ? latest : priorRun;
          const scenario = state?.scenarios.find((candidate) => candidate.id === scenarioId);
          const historical = plans
            .find(({ revision }) => revision === run?.scenarioRevision)
            ?.scenarios.find((candidate) => candidate.id === scenarioId);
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
          const evidence = observationEvidence(state, run, observation).map((item) => ({
            id: item.id,
            description: item.description,
            taskId: task.id,
            runRevision: home ?? 0,
            available: available?.(task.id, item) ?? false,
          }));
          const stale =
            needsReconciliation ||
            filingConflict ||
            !currentLink ||
            currentLink.sourceToken !== sourceToken ||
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
            action: scenario?.action ?? historical?.action ?? scenarioId,
            required: (scenario ?? historical)?.importance !== "supplementary",
            status,
            ...(observation ? { reason: observation.reason ?? observation.actual } : {}),
            evidence,
          };
        },
      );
      const required = checks.filter((check) => check.required);
      const has = (status: OutcomeStatus) => checks.some((check) => check.status === status);
      const status: OutcomeStatus =
        needsReconciliation || filingConflict
          ? "stale"
          : has("failed")
            ? "failed"
            : has("stale")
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
