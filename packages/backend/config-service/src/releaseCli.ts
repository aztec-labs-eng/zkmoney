import { execFileSync } from "child_process"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { DEPLOYABLE_PROFILE_CONTRACTS, profileContractSpec } from "@obsidion/core/constants"
import { readContractLedger } from "./contractLedger.ts"
import { loadEnv } from "./envs.ts"
import { type ReleaseIdentity, type ReleasePlan, ReleaseStore } from "./releaseRecords.ts"

function csv(value?: string): string[] {
  return value?.split(",").map((part) => part.trim()).filter(Boolean) ?? []
}

/**
 * `--fact <key>=<value>`, repeated. The caller resolved these from the facts bus and decides which
 * are client-safe; this only refuses a pair it cannot store. Values may contain `=` (URLs do not,
 * but nothing here should care), so only the first separator splits.
 */
export function parseFacts(pairs: string[]): Record<string, string> {
  const facts: Record<string, string> = {}
  for (const pair of pairs) {
    const at = pair.indexOf("=")
    if (at <= 0) throw new Error(`--fact expects <key>=<value>, got: ${pair}`)
    const key = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    if (!key || !value) throw new Error(`--fact expects a non-empty key and value, got: ${pair}`)
    facts[key] = value
  }
  return facts
}

function parseArgs(argv: string[]) {
  const command = argv.find((arg) => arg !== "--")
  if (!command) {
    throw new Error(
      "release command required: plan | record-infra | record-backend | check-backend | " +
        "contract-selection | record-contracts",
    )
  }
  let env: string | undefined
  let table: string | undefined
  let sourceCommit: string | undefined
  let components: string | undefined
  let services: string | undefined
  let contracts: string | undefined
  let correctPlan = false
  let service: string | undefined
  let ledger: string | undefined
  let version: string | undefined
  let imageTag: string | undefined
  let imageDigest: string | undefined
  const facts: string[] = []
  const start = argv.indexOf(command) + 1
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--env") env = argv[++i]
    else if (arg === "--table") table = argv[++i]
    else if (arg === "--source-commit") sourceCommit = argv[++i]
    else if (arg === "--components") components = argv[++i]
    else if (arg === "--services") services = argv[++i]
    else if (arg === "--contracts") contracts = argv[++i]
    else if (arg === "--fact") facts.push(argv[++i])
    else if (arg === "--service") service = argv[++i]
    else if (arg === "--ledger") ledger = argv[++i]
    else if (arg === "--version") version = argv[++i]
    else if (arg === "--image-tag") imageTag = argv[++i]
    else if (arg === "--image-digest") imageDigest = argv[++i]
    else if (arg === "--correct-plan") correctPlan = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!env) throw new Error("--env <name> is required")
  // Resolved by the caller from the facts bus (.github/scripts/read-ssm-facts.sh): a parameter read is
  // shell's job, not a reason for this process to hold SSM credentials.
  if (!table) throw new Error("--table <name> is required")
  return {
    command,
    env,
    table,
    sourceCommit,
    components,
    services,
    contracts,
    correctPlan,
    facts,
    service,
    imageTag,
    imageDigest,
    ledger,
    version,
  }
}

const RELEASE_COMPONENTS = ["infra", "backend", "contracts"] as const

/**
 * Turn the dispatched component selection into a plan, refusing anything a deploy could never
 * satisfy. Pure and exported so the rules are testable without a store: this is the gate that keeps a
 * plan honest, and component workflows declare their slices with `--correct-plan`, which may add — so
 * a name that slips through here widens the plan to something no deploy will ever record, and the
 * release simply never completes.
 */
export function buildReleasePlan(
  components?: string,
  services?: string,
  contracts?: string,
): ReleasePlan {
  const selected = new Set(csv(components))
  for (const component of selected) {
    if (!RELEASE_COMPONENTS.includes(component as (typeof RELEASE_COMPONENTS)[number])) {
      throw new Error(`unknown release component ${component}`)
    }
  }
  if (selected.size === 0) throw new Error("--components must name infra, backend, and/or contracts")

  // An unnamed contracts component plans everything a deploy can produce.
  const requested = csv(contracts)
  const plannedContracts = selected.has("contracts")
    ? requested.length > 0
      ? requested
      : [...DEPLOYABLE_PROFILE_CONTRACTS]
    : []

  const unknown = plannedContracts.filter((name) => !profileContractSpec(name))
  if (unknown.length > 0) {
    throw new Error(
      `not profile contracts: ${unknown.join(", ")} (known: ${DEPLOYABLE_PROFILE_CONTRACTS.join(", ")})`,
    )
  }
  // `accountFactory` is the case: deployed by the operator runbook, so no release records it.
  const standing = plannedContracts.filter((name) => profileContractSpec(name)?.standing)
  if (standing.length > 0) {
    throw new Error(
      `${standing.join(", ")} is a standing environment fact that no deploy produces, so it cannot be planned`,
    )
  }

  const backendServices = selected.has("backend") ? csv(services) : []
  if (selected.has("backend") && backendServices.length === 0) {
    throw new Error("--services is required when the backend component is planned")
  }
  return { infra: selected.has("infra"), backendServices, contracts: plannedContracts }
}

function headSha(explicit?: string): string {
  return explicit ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = loadEnv(args.env)
  if (!env.profile) throw new Error(`environment ${env.env} has no checked-in config profile`)
  if (!env.network || !["sandbox", "testnet", "mainnet"].includes(env.network)) {
    throw new Error(`environment ${env.env} has no valid network`)
  }
  const identity: ReleaseIdentity = {
    // Stored release attribute, not a flag: renaming it changes the record shape, so it stays
    // `target` until the record schema is revisited.
    target: env.env,
    sourceCommit: headSha(args.sourceCommit),
    profileId: env.profile,
    network: env.network as ReleaseIdentity["network"],
  }
  const store = ReleaseStore.aws(args.table, env.awsRegion)

  if (args.command === "plan") {
    const plan = buildReleasePlan(args.components, args.services, args.contracts)
    const result = await store.declarePlan(identity, plan, args.correctPlan)
    console.log(`release ${identity.sourceCommit}: plan ${result}`)
    return
  }

  if (args.command === "record-infra") {
    const facts = parseFacts(args.facts)
    if (Object.keys(facts).length === 0) throw new Error("record-infra needs at least one --fact")
    await store.recordInfra(identity, facts)
    console.log(`release ${identity.sourceCommit}: recorded ${Object.keys(facts).length} client-safe infra facts`)
    return
  }
  if (args.command === "check-backend") {
    const services = csv(args.services)
    if (services.length === 0) throw new Error("check-backend needs --services")
    await store.assertBackendPlanned(identity, services)
    console.log(`release ${identity.sourceCommit}: ${services.join(", ")} planned`)
    return
  }

  if (args.command === "record-backend") {
    if (!args.service) throw new Error("record-backend needs --service")
    if (!args.imageTag || !args.imageDigest) {
      throw new Error("record-backend needs --image-tag and --image-digest")
    }
    await store.recordBackendService(identity, args.service, {
      imageTag: args.imageTag,
      imageDigest: args.imageDigest,
    })
    console.log(`release ${identity.sourceCommit}: recorded ${args.service} as ${args.imageTag}`)
    return
  }

  if (args.command === "contract-selection") {
    // What to deploy: an explicit selection, else whatever the plan declared. Printed bare so the
    // deploy script can pass it straight to --includes.
    const requested = csv(args.contracts)
    const release = await store.get(identity.sourceCommit)
    if (!release?.plan) throw new Error(`release ${identity.sourceCommit} has no declared plan`)
    const selected = requested.length > 0 ? requested : release.plan.contracts
    const unplanned = selected.filter((contract) => !release.plan!.contracts.includes(contract))
    if (unplanned.length > 0) {
      throw new Error(
        `not in the plan for ${identity.sourceCommit}: ${unplanned.join(", ")} (planned: ${
          release.plan.contracts.join(", ") || "none"
        })`,
      )
    }
    process.stdout.write(selected.join(","))
    return
  }

  if (args.command === "record-contracts") {
    if (!args.ledger || !args.version) throw new Error("record-contracts needs --ledger and --version")
    const selected = csv(args.contracts)
    const facts = readContractLedger(args.ledger, args.version, identity.network, selected)
    await store.recordContracts(identity, facts)
    console.log(
      `release ${identity.sourceCommit}: recorded ${Object.keys(facts).length} contracts from ${args.version}`,
    )
    return
  }

  throw new Error(`unknown release command: ${args.command}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}

