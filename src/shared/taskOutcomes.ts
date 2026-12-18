import { z } from "zod";
import { validationOutcomeLinkSchema } from "./liveValidation";
import { planOutcomeIdSchema } from "./planParts";

const outcomeStatus = z.enum([
  "not-tested",
  "stale",
  "failed",
  "accepted-gap",
  "observed",
  "verified",
]);
export type OutcomeStatus = z.infer<typeof outcomeStatus>;

export const taskOutcomesSchema = z.object({
  source: z.object({ taskId: z.string(), key: z.string(), cardId: z.string(), partId: z.string() }),
  sourceToken: z.string(),
  filingConflict: z.boolean(),
  items: z.array(
    z.object({
      id: planOutcomeIdSchema,
      goalQuote: z.string(),
      needsReconciliation: z.boolean(),
      status: outcomeStatus,
      checks: z.array(
        z.object({
          id: z.string(),
          action: z.string(),
          required: z.boolean(),
          current: z.boolean(),
          status: outcomeStatus,
          reason: z.string().optional(),
          evidence: z.array(
            z.object({
              id: z.string(),
              description: z.string(),
              taskId: z.string(),
              runRevision: z.number(),
              available: z.boolean(),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type TaskOutcomes = z.infer<typeof taskOutcomesSchema>;

const archivedEvidence =
  taskOutcomesSchema.shape.items.element.shape.checks.element.shape.evidence.element.omit({
    available: true,
  });
const archivedCheck = taskOutcomesSchema.shape.items.element.shape.checks.element
  .omit({ status: true, evidence: true })
  .extend({ evidence: z.array(archivedEvidence) });
export const archivedOutcomeFactsSchema = taskOutcomesSchema.omit({ items: true }).extend({
  items: z.array(
    taskOutcomesSchema.shape.items.element
      .omit({ status: true, checks: true })
      .extend({ checks: z.array(archivedCheck) }),
  ),
  bindings: z.array(
    z.object({ revision: z.number(), links: z.array(validationOutcomeLinkSchema) }),
  ),
});
export type ArchivedOutcomeFacts = z.infer<typeof archivedOutcomeFactsSchema>;
