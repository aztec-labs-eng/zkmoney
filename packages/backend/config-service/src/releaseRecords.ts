import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"

export const FULL_SOURCE_COMMIT = /^[0-9a-f]{40}$/

export interface ReleaseIdentity {
  sourceCommit: string
  target: string
  profileId: string
  network: "sandbox" | "testnet" | "mainnet"
}

export interface ReleasePlan {
  infra: boolean
  backendServices: string[]
  contracts: string[]
}

export interface BackendReleaseService {
  imageTag: string
  imageDigest: string
  recordedAt: string
}

/**
 * One entry per deployed contract, both layers in one map — the shape the published profile uses.
 * `classId` present means L2; an L1 entry has only an address, and the address widths tell them
 * apart anyway. A class deployed without a canonical instance (paylink, alphaAccount) carries no
 * address. `artifactHash` is deploy provenance, not client config.
 */
export interface ContractRelease {
  address?: string
  classId?: string
  artifactHash?: string
  recordedAt: string
}

export interface DeploymentRelease {
  sourceCommit: string
  target: string
  profileId: string
  network: ReleaseIdentity["network"]
  plan?: ReleasePlan
  // Each component is a plain name-keyed map whose entries stamp their own recordedAt: deploys
  // land independently, so there is no group-level moment to record.
  components: {
    infra?: { facts: Record<string, string>; recordedAt: string }
    backend: Record<string, BackendReleaseService>
    contracts: Record<string, ContractRelease>
  }
  createdAt: string
  updatedAt: string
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

function assertIdentity(identity: ReleaseIdentity): void {
  if (!FULL_SOURCE_COMMIT.test(identity.sourceCommit)) {
    throw new Error(`source commit must be a full lowercase 40-character SHA: ${identity.sourceCommit}`)
  }
  if (!identity.target || !identity.profileId) throw new Error("release target and profileId are required")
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
    return result.Item ? (unmarshall(result.Item as never) as DeploymentRelease) : undefined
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

  private identityCondition(identity: ReleaseIdentity) {
    return {
      ConditionExpression: "#target = :target AND profileId = :profileId AND #network = :network",
      ExpressionAttributeNames: { "#target": "target", "#network": "network" },
    }
  }

  async declarePlan(
    identity: ReleaseIdentity,
    requested: ReleasePlan,
    correctPlan = false,
  ): Promise<"created" | "unchanged" | "corrected"> {
    const record = await this.ensure(identity)
    const plan = normalizeReleasePlan(requested)
    validatePlanAgainstRecord(record, plan)
    if (record.plan && samePlan(record.plan, plan)) return "unchanged"
    if (record.plan) {
      if (!correctPlan) throw new Error("release already has a different plan; pass --correct-plan to add components")
      if (
        (record.plan.infra && !plan.infra) ||
        !includesAll(plan.backendServices, record.plan.backendServices) ||
        !includesAll(plan.contracts, record.plan.contracts)
      ) {
        throw new Error("--correct-plan may add components but may not remove anything from the existing plan")
      }
    }
    const now = this.now().toISOString()
    const condition = this.identityCondition(identity)
    await this.client.send(
      new UpdateItemCommand({
        TableName: this.tableName,
        Key: marshall({ sourceCommit: identity.sourceCommit }),
        UpdateExpression: "SET #plan = :plan, updatedAt = :updatedAt",
        ...condition,
        ExpressionAttributeNames: { ...condition.ExpressionAttributeNames, "#plan": "plan" },
        ExpressionAttributeValues: marshall({
          ":target": identity.target,
          ":profileId": identity.profileId,
          ":network": identity.network,
          ":plan": plan,
          ":updatedAt": now,
        }),
      }),
    )
    return record.plan ? "corrected" : "created"
  }

  async recordInfra(identity: ReleaseIdentity, facts: Record<string, string>): Promise<void> {
    await this.ensure(identity)
    const now = this.now().toISOString()
    const condition = this.identityCondition(identity)
    await this.client.send(
      new UpdateItemCommand({
        TableName: this.tableName,
        Key: marshall({ sourceCommit: identity.sourceCommit }),
        UpdateExpression: "SET components.infra = :infra, updatedAt = :updatedAt",
        ...condition,
        ExpressionAttributeValues: marshall({
          ":target": identity.target,
          ":profileId": identity.profileId,
          ":network": identity.network,
          ":infra": { facts, recordedAt: now },
          ":updatedAt": now,
        }),
      }),
    )
  }
}

