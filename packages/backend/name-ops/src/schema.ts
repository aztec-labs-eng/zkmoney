import { z } from "zod"

export const DEPLOYED_TARGETS = ["staging", "prod"] as const

const deployedTarget = z.enum(DEPLOYED_TARGETS)
const sourceTarget = z.enum([...DEPLOYED_TARGETS, "all"])
const batchId = z.string().regex(/^[a-z0-9][a-z0-9._-]{2,79}$/)
const bareName = z.string().min(1).max(32)
const reason = z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,63}$/)
const uuid = z.uuid()
const tokenHash = z.string().regex(/^0x[0-9a-f]{64}$/)

const sourceCommon = {
  schemaVersion: z.literal(1),
  batchId,
  target: sourceTarget,
}

export const sourceBatchSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...sourceCommon,
  operation: z.literal("blocklist.add"),
    items: z.array(z.strictObject({ name: bareName, reason })).min(1).max(5_000),
  }),
  z.strictObject({
    ...sourceCommon,
    operation: z.literal("grants.add"),
    items: z.array(z.strictObject({ name: bareName })).min(1).max(500),
  }),
  z.strictObject({
    ...sourceCommon,
    operation: z.literal("grants.revoke"),
    items: z.array(z.strictObject({ id: uuid, name: bareName })).min(1).max(500),
  }),
])

const invocationCommon = {
  schemaVersion: z.literal(1),
  batchId,
  target: deployedTarget,
  sourceSha: z.string().regex(/^[0-9a-f]{40}$/),
  batchSha256: z.string().regex(/^[0-9a-f]{64}$/),
  runId: z.string().regex(/^\d{1,30}$/),
  actor: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/),
}

export const invocationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...invocationCommon,
    operation: z.literal("blocklist.add"),
    items: z.array(z.strictObject({ name: bareName, reason })).min(1).max(5_000),
  }),
  z.strictObject({
    ...invocationCommon,
    operation: z.literal("grants.add"),
    items: z.array(z.strictObject({ id: uuid, name: bareName, tokenHash })).min(1).max(500),
  }),
  z.strictObject({
    ...invocationCommon,
    operation: z.literal("grants.revoke"),
    items: z.array(z.strictObject({ id: uuid, name: bareName })).min(1).max(500),
  }),
])

export type DeployedTarget = (typeof DEPLOYED_TARGETS)[number]
export type SourceBatch = z.infer<typeof sourceBatchSchema>
export type Invocation = z.infer<typeof invocationSchema>

export class BatchValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BatchValidationError"
  }
}

export function parseSourceBatch(value: unknown): SourceBatch {
  const parsed = sourceBatchSchema.safeParse(value)
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "root").join(", ")
    throw new BatchValidationError(`source batch schema failed at: ${paths}`)
  }
  assertBatchUniqueness(parsed.data)
  return parsed.data
}

export function parseInvocation(value: unknown): Invocation {
  const parsed = invocationSchema.safeParse(value)
  if (!parsed.success) throw new BatchValidationError("invocation schema is invalid")
  assertBatchUniqueness(parsed.data)
  return parsed.data
}

function assertBatchUniqueness(batch: SourceBatch | Invocation): void {
  assertUnique(batch.items.map((item) => item.name), "names")
  if (batch.operation === "grants.add") {
    const preparedItems: { id: string; name: string; tokenHash: string }[] = []
    for (const item of batch.items) {
      if ("id" in item && "tokenHash" in item) preparedItems.push(item)
    }
    if (preparedItems.length > 0) {
      assertUnique(preparedItems.map((item) => item.id), "grant ids")
      assertUnique(preparedItems.map((item) => item.tokenHash), "grant token hashes")
    }
  }
  if (batch.operation === "grants.revoke") {
    assertUnique(batch.items.map((item) => item.id), "grant ids")
  }
}

function assertUnique(values: readonly string[], field: string): void {
  if (new Set(values).size !== values.length) {
    throw new BatchValidationError(`batch contains duplicate ${field}`)
  }
}
