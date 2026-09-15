import { composeNameHash, requireCanonicalBareName } from "./names.js"
import { withNameOpsTransaction } from "./database.js"
import { addBlocklist, addGrants, revokeGrants } from "./operations.js"
import { resolveNameDomain } from "./profile.js"
import { DEPLOYED_TARGETS, parseInvocation } from "./schema.js"

export async function handler(event: unknown): Promise<Record<string, unknown>> {
  const startedAt = Date.now()
  let audit: Record<string, string> = {}
  try {
    const invocation = parseInvocation(event)
    audit = {
      batchId: invocation.batchId,
      operation: invocation.operation,
      target: invocation.target,
      sourceSha: invocation.sourceSha,
      batchSha256: invocation.batchSha256,
      runId: invocation.runId,
      actor: invocation.actor,
    }
    const deployedTier = process.env.OBSIDION_TIER
    if (!DEPLOYED_TARGETS.includes(deployedTier as (typeof DEPLOYED_TARGETS)[number])) {
      throw new Error("name-ops deployment tier is invalid")
    }
    if (deployedTier !== invocation.target) {
      throw new Error("name-ops invocation target does not match its deployment")
    }

    for (const item of invocation.items) requireCanonicalBareName(item.name)
    const domain = await resolveNameDomain(process.env)
    const result = await withNameOpsTransaction(process.env, async (client) => {
      switch (invocation.operation) {
        case "blocklist.add":
          return addBlocklist(
            client,
            invocation.items.map((item) => ({
              nameHash: composeNameHash(item.name, domain),
              reason: item.reason,
            })),
          )
        case "grants.add":
          return addGrants(
            client,
            invocation.items.map((item) => ({
              id: item.id,
              nameHash: composeNameHash(item.name, domain),
              tokenHash: item.tokenHash,
            })),
          )
        case "grants.revoke":
          return revokeGrants(
            client,
            invocation.items.map((item) => ({
              id: item.id,
              nameHash: composeNameHash(item.name, domain),
            })),
          )
      }
    })

    const response = { ok: true, ...audit, itemCount: invocation.items.length, ...result }
    console.log(
      JSON.stringify({
        event: "name_ops_batch_applied",
        ...response,
        durationMs: Date.now() - startedAt,
      }),
    )
    return response
  } catch (error) {
    const errorRecord = error as { name?: string; code?: string }
    console.error(
      JSON.stringify({
        event: "name_ops_batch_failed",
        ...audit,
        errorName: errorRecord.name ?? typeof error,
        ...(errorRecord.code ? { databaseCode: errorRecord.code } : {}),
        durationMs: Date.now() - startedAt,
      }),
    )
    throw new Error("name-ops batch failed")
  }
}
