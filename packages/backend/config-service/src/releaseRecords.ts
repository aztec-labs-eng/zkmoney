import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import { createHash } from "crypto"
import { z } from "zod"
import { profileContractSpec } from "@obsidion/core/constants"

export const FULL_SOURCE_COMMIT = /^[0-9a-f]{40}$/
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const FIELD = /^0x[0-9a-fA-F]{64}$/

const isoInstant = z.iso.datetime({ offset: true })

/**
 * The record is written by us but read back from a store that can hold anything: a row written by an
 * older build, a deploy that died mid-write, an incident edit. Parsing on read is the trust boundary,
 * and the schema doubles as the type.
 */
const releasePlanSchema = z.strictObject({
  infra: z.boolean(),
  backendServices: z.array(z.string().min(1)),
  contracts: z.array(z.string().min(1)),
})

const backendServiceSchema = z.strictObject({
  imageTag: z.string().min(1),
  imageDigest: z.string().regex(IMAGE_DIGEST),
  recordedAt: isoInstant,
})

/**
 * One entry per deployed contract, both layers in one map — the shape the published profile uses.
 * What each field means is fixed by the contract's kind in `PROFILE_CONTRACTS`, not guessed from
 * which fields happen to be present; `assertContractShape` below is where a kind is enforced.
 * `artifactHash` is deploy evidence, never client config.
 *
 * `meta` is consumer-owned config with no other home — ClaimFPC's `configHash` and
 * `policyManifest`. It rides on the release rather than being inherited from the previous profile
 * version, because a manifest that describes the previous deployment is worse than none: consumers
 * recompute the policy root, so the mismatch surfaces at the wallet instead of at publish.
 */
const contractReleaseSchema = z
  .strictObject({
    address: z.string().regex(L1_ADDRESS).or(z.string().regex(FIELD)).optional(),
    classId: z.string().regex(FIELD).optional(),
    artifactHash: z.string().regex(FIELD).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    recordedAt: isoInstant,
  })
  .refine((entry) => entry.address !== undefined || entry.classId !== undefined, {
    message: "a contract release needs an address, a classId, or both",
  })

const releaseSchema = z.strictObject({
  sourceCommit: z.string().regex(FULL_SOURCE_COMMIT),
  target: z.string().min(1),
  profileId: z.string().min(1),
  network: z.enum(["sandbox", "testnet", "mainnet"]),
  plan: releasePlanSchema.optional(),
  // Each component is a plain name-keyed map whose entries stamp their own recordedAt: deploys land
  // independently, so there is no group-level moment to record.
  components: z.strictObject({
    infra: z.strictObject({ facts: z.record(z.string(), z.string()), recordedAt: isoInstant }).optional(),
    backend: z.record(z.string(), backendServiceSchema),
    contracts: z.record(z.string(), contractReleaseSchema),
  }),
  createdAt: isoInstant,
  updatedAt: isoInstant,
})

export type ReleasePlan = z.infer<typeof releasePlanSchema>
export type BackendReleaseService = z.infer<typeof backendServiceSchema>
export type ContractRelease = z.infer<typeof contractReleaseSchema>
export type DeploymentRelease = z.infer<typeof releaseSchema>

export interface ReleaseIdentity {
  sourceCommit: string
  target: string
  profileId: string
  network: DeploymentRelease["network"]
}

export interface DynamoSender {
  send(command: unknown): Promise<unknown>
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort()
}

export function normalizeReleasePlan(plan: ReleasePlan): ReleasePlan {
  return {
    infra: plan.infra,
    backendServices: sortedUnique(plan.backendServices),
    contracts: sortedUnique(plan.contracts),
  }
}

function sortedRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))) as Record<string, T>
}

export function parseDeploymentRelease(value: unknown): DeploymentRelease {
  const release = releaseSchema.parse(value)
  if (release.plan) release.plan = normalizeReleasePlan(release.plan)
  return release
}

/**
 * The digest identifies a deployment, not a row: timestamps are excluded and every map is sorted, so
 * three deploys landing in any order over any span still hash to the same value. It is stamped into
 * the profile version, which is what lets a published version be traced back to one release.
 */
export function normalizedReleasePayload(release: DeploymentRelease): Record<string, unknown> {
  if (!release.plan) throw new Error(`release ${release.sourceCommit} has no declared plan`)
  const withoutTimestamp = <T extends { recordedAt: string }>(entry: T) => {
    const { recordedAt: _recordedAt, ...rest } = entry
    return rest
  }
  return {
    sourceCommit: release.sourceCommit,
    target: release.target,
    profileId: release.profileId,
    network: release.network,
    plan: normalizeReleasePlan(release.plan),
    components: {
      ...(release.components.infra ? { infra: sortedRecord(release.components.infra.facts) } : {}),
      backend: sortedRecord(
        Object.fromEntries(
          Object.entries(release.components.backend).map(([service, result]) => [service, withoutTimestamp(result)]),
        ),
      ),
      contracts: sortedRecord(
        Object.fromEntries(
          Object.entries(release.components.contracts).map(([name, result]) => [name, withoutTimestamp(result)]),
        ),
      ),
    },
  }
}

export function releaseDigest(release: DeploymentRelease): string {
  const payload = JSON.stringify(normalizedReleasePayload(release))
  return `sha256:${createHash("sha256").update(payload).digest("hex")}`
}

/**
 * What a recorded contract must carry to be evidence of its own deployment, by kind. An earlier
 * version of this demanded an `artifactHash` from every planned contract, which no `l1-address` or
 * `l2-class` contract can ever have — the first has no artifact of ours behind it and the second is
 * a compiled class id, not a deployment. Requiring it made a valid release permanently incomplete.
 *
 * The hash stays required where it is meaningful, on an `l2-instance`: an address whose code we
 * cannot identify is not evidence, even though the hash itself never reaches the profile.
 */
export function assertContractShape(name: string, entry: ContractRelease): void {
  const spec = profileContractSpec(name)
  if (!spec) throw new Error(`${name} is not a profile contract (see PROFILE_CONTRACTS)`)
  if (spec.standing) {
    throw new Error(`${name} is a standing environment fact and may not be recorded against a release`)
  }
  const need = (field: "address" | "classId" | "artifactHash") => {
    if (!entry[field]) throw new Error(`${name} (${spec.kind}) is missing ${field}`)
  }
  const forbid = (field: "address" | "classId") => {
    if (entry[field]) throw new Error(`${name} (${spec.kind}) must not carry ${field}`)
  }
  switch (spec.kind) {
    case "l1-address":
      need("address")
      forbid("classId")
      break
    case "l2-instance":
      need("address")
      need("classId")
      need("artifactHash")
      break
    case "l2-class":
      // A class has no canonical instance, so an address here would be invented.
      need("classId")
      forbid("address")
      break
  }
  // Fail at publish, where an operator can act, rather than at the wallet where a recomputed policy
  // root simply refuses to match.
  if (spec.policyBearing) {
    const meta = entry.meta
    if (!meta?.policyManifest || !meta?.configHash) {
      throw new Error(
        `${name} is policy-bearing and must record both configHash and policyManifest; ` +
          `inheriting the previous version's would describe the previous deployment`,
      )
    }
  }
}

/**
 * A release is complete when every planned component has published its result. This is the whole
 * reason a plan is declared up front: without it a profile version could be composed from a release
 * whose contracts never deployed, and it would look entirely normal.
 */
export function assertReleaseComplete(release: DeploymentRelease): DeploymentRelease {
  const parsed = parseDeploymentRelease(release)
  if (!parsed.plan) throw new Error(`release ${parsed.sourceCommit} has no declared plan`)
  if (parsed.plan.infra && !parsed.components.infra) {
    throw new Error("release is incomplete: infra facts missing")
  }
  const missingServices = parsed.plan.backendServices.filter((service) => !parsed.components.backend[service])
  if (missingServices.length > 0) {
    throw new Error(`release is incomplete: backend services missing: ${missingServices.join(", ")}`)
  }
  const missingContracts = parsed.plan.contracts.filter((contract) => !parsed.components.contracts[contract])
  if (missingContracts.length > 0) {
    throw new Error(`release is incomplete: contract facts missing: ${missingContracts.join(", ")}`)
  }
  for (const name of parsed.plan.contracts) {
    assertContractShape(name, parsed.components.contracts[name])
  }
  return parsed
}

function assertIdentity(identity: ReleaseIdentity): void {
  if (!FULL_SOURCE_COMMIT.test(identity.sourceCommit)) {
    throw new Error(`source commit must be a full lowercase 40-character SHA: ${identity.sourceCommit}`)
  }
  if (!identity.target || !identity.profileId) throw new Error("release target and profileId are required")
}

/** How many times a conditional plan write re-reads and re-merges before giving up. */
const PLAN_WRITE_ATTEMPTS = 4

/**
 * The union of two plans. `--correct-plan` may add but never remove, so merging a concurrent writer's
 * plan with this one is exactly the operation the flag already promises.
 */
function unionPlans(left: ReleasePlan, right: ReleasePlan): ReleasePlan {
  return normalizeReleasePlan({
    infra: left.infra || right.infra,
    backendServices: [...left.backendServices, ...right.backendServices],
    contracts: [...left.contracts, ...right.contracts],
  })
}

function samePlan(left: ReleasePlan, right: ReleasePlan): boolean {
  return JSON.stringify(normalizeReleasePlan(left)) === JSON.stringify(normalizeReleasePlan(right))
}

function includesAll(haystack: string[], needles: string[]): boolean {
  const values = new Set(haystack)
  return needles.every((value) => values.has(value))
}

function validatePlanAgainstRecord(record: DeploymentRelease, plan: ReleasePlan): void {
  if (record.components.infra && !plan.infra) {
    throw new Error("release plan must include infra because infra facts are already recorded")
  }
  const recordedServices = Object.keys(record.components.backend)
  if (!includesAll(plan.backendServices, recordedServices)) {
    throw new Error(`release plan may not discard recorded backend services: ${recordedServices.join(", ")}`)
  }
  const recordedContracts = Object.keys(record.components.contracts)
  if (!includesAll(plan.contracts, recordedContracts)) {
    throw new Error(`release plan may not discard recorded contracts: ${recordedContracts.join(", ")}`)
  }
}

export class ReleaseStore {
  constructor(
    readonly tableName: string,
    readonly client: DynamoSender,
    readonly now: () => Date = () => new Date(),
  ) {}

  static aws(tableName: string, region: string): ReleaseStore {
    return new ReleaseStore(tableName, new DynamoDBClient({ region }) as unknown as DynamoSender)
  }

  async get(sourceCommit: string): Promise<DeploymentRelease | undefined> {
    const result = (await this.client.send(
      new GetItemCommand({
        TableName: this.tableName,
        Key: marshall({ sourceCommit }),
        ConsistentRead: true,
      }),
    )) as { Item?: Record<string, unknown> }
    return result.Item ? parseDeploymentRelease(unmarshall(result.Item as never)) : undefined
  }

  private async ensure(identity: ReleaseIdentity): Promise<DeploymentRelease> {
    assertIdentity(identity)
    const now = this.now().toISOString()
    const initial: DeploymentRelease = {
      ...identity,
      components: { backend: {}, contracts: {} },
      createdAt: now,
      updatedAt: now,
    }
    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: marshall(initial, { removeUndefinedValues: true }),
          ConditionExpression: "attribute_not_exists(sourceCommit)",
        }),
      )
      return initial
    } catch (error) {
      if (
        !(error instanceof ConditionalCheckFailedException) &&
        (error as { name?: string }).name !== "ConditionalCheckFailedException"
      ) {
        throw error
      }
    }
    const existing = await this.get(identity.sourceCommit)
    if (!existing) throw new Error(`release ${identity.sourceCommit} disappeared after conditional create`)
    if (
      existing.target !== identity.target ||
      existing.profileId !== identity.profileId ||
      existing.network !== identity.network
    ) {
      throw new Error(
        `release identity mismatch for ${identity.sourceCommit}: stored ${existing.target}/${existing.profileId}/${existing.network}, requested ${identity.target}/${identity.profileId}/${identity.network}`,
      )
    }
    return existing
  }

  /**
   * Every component write is the same conditional update: touch one subtree, stamp updatedAt, and
   * fail if the stored identity has moved under us. Names are aliased because `target`, `network`,
   * and `plan` are DynamoDB reserved words.
   */
  private async update(
    identity: ReleaseIdentity,
    setExpression: string,
    values: Record<string, unknown>,
    names: Record<string, string> = {},
    /** Extra guard ANDed onto the identity condition, for a compare-and-set write. */
    guard?: string,
  ): Promise<void> {
    const identityCondition = "#target = :target AND profileId = :profileId AND #network = :network"
    await this.client.send(
      new UpdateItemCommand({
        TableName: this.tableName,
        Key: marshall({ sourceCommit: identity.sourceCommit }),
        UpdateExpression: `SET ${setExpression}, updatedAt = :updatedAt`,
        ConditionExpression: guard ? `${identityCondition} AND (${guard})` : identityCondition,
        ExpressionAttributeNames: { "#target": "target", "#network": "network", ...names },
        ExpressionAttributeValues: marshall(
          {
            ":target": identity.target,
            ":profileId": identity.profileId,
            ":network": identity.network,
            ":updatedAt": this.now().toISOString(),
            ...values,
          },
          { removeUndefinedValues: true },
        ),
      }),
    )
  }

  async declarePlan(
    identity: ReleaseIdentity,
    requested: ReleasePlan,
    correctPlan = false,
    attempts = PLAN_WRITE_ATTEMPTS,
  ): Promise<"created" | "unchanged" | "corrected"> {
    const plan = normalizeReleasePlan(requested)
    /**
     * The plan the operator was reasoning about. The removal check is made against this and never
     * against a later read: a component another writer added concurrently is not something this
     * caller asked to remove, and treating it that way turns a correctable race into a hard error.
     */
    let observedByOperator: ReleasePlan | undefined
    let created = false

    for (let attempt = 1; ; attempt++) {
      const record = await this.ensure(identity)
      observedByOperator ??= record.plan
      created = !record.plan

      validatePlanAgainstRecord(record, plan)
      if (record.plan && samePlan(record.plan, plan)) return "unchanged"
      if (observedByOperator) {
        if (!correctPlan) {
          throw new Error("release already has a different plan; pass --correct-plan to add components")
        }
        if (
          (observedByOperator.infra && !plan.infra) ||
          !includesAll(plan.backendServices, observedByOperator.backendServices) ||
          !includesAll(plan.contracts, observedByOperator.contracts)
        ) {
          throw new Error("--correct-plan may add components but may not remove anything from the existing plan")
        }
      }

      /**
       * Union with what is stored right now, so a concurrent correction's addition survives this
       * one. `--correct-plan` may only ever add, so a union is exactly its semantics rather than a
       * convenient approximation.
       */
      const merged = record.plan ? unionPlans(record.plan, plan) : plan
      if (record.plan && samePlan(record.plan, merged)) return "unchanged"

      try {
        /**
         * Conditioned on the plan we just observed, not merely on identity. Without this, two
         * concurrent `--correct-plan` runs both read plan P, both write their own P+one, and the
         * later write silently drops the other's addition.
         */
        await this.update(
          identity,
          "#plan = :plan",
          { ":plan": merged, ...(record.plan ? { ":observed": record.plan } : {}) },
          { "#plan": "plan" },
          record.plan ? "#plan = :observed" : "attribute_not_exists(#plan)",
        )
        return created ? "created" : "corrected"
      } catch (error) {
        const conflict =
          error instanceof ConditionalCheckFailedException ||
          (error as { name?: string }).name === "ConditionalCheckFailedException"
        if (!conflict || attempt >= attempts) throw error
        // Another writer moved the plan under us: re-read, re-merge, try again.
      }
    }
  }

  /**
   * One service, its own subtree: services roll one at a time and in any order, so a write must never
   * carry the rest of the map. Recording a service the plan never mentioned is refused — the roll has
   * already happened by then, but a release that claims work nobody planned is worse than a loud
   * failure the operator resolves with --correct-plan.
   */
  async recordBackendService(
    identity: ReleaseIdentity,
    service: string,
    result: Omit<BackendReleaseService, "recordedAt">,
  ): Promise<void> {
    const record = await this.ensure(identity)
    if (!record.plan) throw new Error(`release ${identity.sourceCommit} has no declared plan`)
    if (!record.plan.backendServices.includes(service)) {
      throw new Error(
        `${service} is not in the plan for ${identity.sourceCommit} (${record.plan.backendServices.join(", ") || "none"})`,
      )
    }
    await this.update(
      identity,
      "components.backend.#service = :result",
      { ":result": { ...result, recordedAt: this.now().toISOString() } },
      { "#service": service },
    )
  }

  /**
   * Contract results, one entry per contract, each in its own subtree. A contracts deploy is
   * per-contract and resumable — a crashed run keeps whatever already landed — so recording follows
   * the same grain rather than replacing the whole map.
   */
  async recordContracts(
    identity: ReleaseIdentity,
    contracts: Record<string, Omit<ContractRelease, "recordedAt">>,
  ): Promise<void> {
    const record = await this.ensure(identity)
    if (!record.plan) throw new Error(`release ${identity.sourceCommit} has no declared plan`)
    const unplanned = Object.keys(contracts).filter((name) => !record.plan!.contracts.includes(name))
    if (unplanned.length > 0) {
      throw new Error(
        `not in the plan for ${identity.sourceCommit}: ${unplanned.join(", ")} (planned: ${
          record.plan.contracts.join(", ") || "none"
        })`,
      )
    }
    const recordedAt = this.now().toISOString()
    for (const [name, result] of Object.entries(contracts)) {
      await this.update(identity, "components.contracts.#name = :result", { ":result": { ...result, recordedAt } }, {
        "#name": name,
      })
    }
  }

  /** Pre-flight for a roll: fail before touching ECS if these services were never planned. */
  async assertBackendPlanned(identity: ReleaseIdentity, services: string[]): Promise<void> {
    const record = await this.get(identity.sourceCommit)
    if (!record?.plan) throw new Error(`release ${identity.sourceCommit} has no declared plan`)
    const unplanned = services.filter((service) => !record.plan!.backendServices.includes(service))
    if (unplanned.length > 0) {
      throw new Error(
        `not planned for ${identity.sourceCommit}: ${unplanned.join(", ")} (planned: ${
          record.plan.backendServices.join(", ") || "none"
        })`,
      )
    }
  }

  async recordInfra(identity: ReleaseIdentity, facts: Record<string, string>): Promise<void> {
    await this.ensure(identity)
    await this.update(identity, "components.infra = :infra", {
      ":infra": { facts, recordedAt: this.now().toISOString() },
    })
  }
}

