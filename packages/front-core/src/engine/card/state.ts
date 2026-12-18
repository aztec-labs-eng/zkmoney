import { z } from "zod"
const amount = z.string().regex(/^(0|[1-9][0-9]*)$/)
export const cardStateSchema = z.object({
  holderStatus: z.string(),
  caps: z
    .object({
      revision: amount,
      perTransaction: amount,
      perDay: amount,
      processorStatus: z.string(),
    })
    .nullable(),
  capsEffective: z.object({ perTransaction: amount, perDay: amount }).nullable(),
  capsConfirmed: z.object({ revision: amount, perTransaction: amount, perDay: amount }).nullable(),
  cards: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      user_lock_desired: z.boolean(),
      provider_restriction: z.enum(["none", "locked", "closed", "unknown"]),
      user_intent_revision: amount,
    }),
  ),
  vaults: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      observation: z.object({
        state: z.enum(["current", "stale", "unavailable"]),
        checkpointId: z.string().nullable(),
        revision: amount.nullable(),
        finality: z.literal("finalized"),
      }),
      available: z.object({ purchase: amount.nullable(), fast: amount.nullable() }),
      admitted_cash: amount.nullable(),
      raw_token_cash: amount.nullable(),
      holds: amount,
      unpaid_debits: amount,
      unpaid_credits: amount,
      withdrawals: amount,
      accounting_blocked: z.boolean().nullable(),
      height: amount.nullable(),
      block_time: z.string().nullable(),
    }),
  ),
})
export type CardStateSnapshot = z.infer<typeof cardStateSchema>

export const cardHistorySchema = z.object({
  transactions: z.array(
    z.object({
      id: z.string(),
      created_at: z.string(),
      card_id: z.string().nullable().optional(),
      decision: z.enum(["approve", "decline"]).nullable().optional(),
      posting_id: z.string().nullable(),
      direction: z.enum(["debit", "credit"]).nullable(),
      amount_token: amount.nullable(),
      finalized_paid: amount.nullable(),
      status: z.string().nullable(),
    }),
  ),
})
export type CardHistorySnapshot = z.infer<typeof cardHistorySchema>

/** Safe lifecycle projections. Provider evidence and refusal bodies never enter these records. */
const lifecycleRecord = z.object({
  id: z.uuid(),
  status: z.string(),
  local_revision: amount,
  updated_at: z.iso.datetime(),
})
export const cardApplicationsSchema = z.array(lifecycleRecord)
export const cardDisputesSchema = z.array(lifecycleRecord.extend({ transaction_id: z.uuid() }))
export type CardApplications = z.infer<typeof cardApplicationsSchema>
export type CardDisputes = z.infer<typeof cardDisputesSchema>
