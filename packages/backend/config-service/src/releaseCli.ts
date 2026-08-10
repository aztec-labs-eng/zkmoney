import { execFileSync } from "child_process"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { loadTarget, resolveClientSafeInfraFacts, resolveReleaseTable } from "./facts.ts"
import { type ReleaseIdentity, type ReleasePlan, ReleaseStore } from "./releaseRecords.ts"

function csv(value?: string): string[] {
  return value?.split(",").map((part) => part.trim()).filter(Boolean) ?? []
}

function parseArgs(argv: string[]) {
  const command = argv.find((arg) => arg !== "--")
  if (!command) throw new Error("release command required: plan | record-infra")
  let target: string | undefined
  let sourceCommit: string | undefined
  let components: string | undefined
  let services: string | undefined
  let contracts: string | undefined
  let correctPlan = false
  const start = argv.indexOf(command) + 1
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--target") target = argv[++i]
    else if (arg === "--source-commit") sourceCommit = argv[++i]
    else if (arg === "--components") components = argv[++i]
    else if (arg === "--services") services = argv[++i]
    else if (arg === "--contracts") contracts = argv[++i]
    else if (arg === "--correct-plan") correctPlan = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!target) throw new Error("--target <name> is required")
  return { command, target, sourceCommit, components, services, contracts, correctPlan }
}

function headSha(explicit?: string): string {
  return explicit ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const target = loadTarget(args.target)
  if (!target.config?.profile) throw new Error(`target ${target.target} has no checked-in config profile`)
  if (!target.contracts?.network || !["sandbox", "testnet", "mainnet"].includes(target.contracts.network)) {
    throw new Error(`target ${target.target} has no valid contracts.network`)
  }
  const identity: ReleaseIdentity = {
    target: target.target,
    sourceCommit: headSha(args.sourceCommit),
    profileId: target.config.profile,
    network: target.contracts.network as ReleaseIdentity["network"],
  }
  const table = await resolveReleaseTable(target)
  const store = ReleaseStore.aws(table, target.awsRegion)

  if (args.command === "plan") {
    const components = new Set(csv(args.components))
    for (const component of components) {
      if (!new Set(["infra", "backend", "contracts"]).has(component)) {
        throw new Error(`unknown release component ${component}`)
      }
    }
    if (components.size === 0) throw new Error("--components must name infra, backend, and/or contracts")
    const plan: ReleasePlan = {
      infra: components.has("infra"),
      backendServices: components.has("backend") ? csv(args.services) : [],
      contracts: components.has("contracts") ? csv(args.contracts) : [],
    }
    if (components.has("backend") && plan.backendServices.length === 0) {
      throw new Error("--services is required when the backend component is planned")
    }
    if (components.has("contracts") && plan.contracts.length === 0) {
      throw new Error("--contracts is required when the contracts component is planned")
    }
    const result = await store.declarePlan(identity, plan, args.correctPlan)
    console.log(`release ${identity.sourceCommit}: plan ${result}`)
    return
  }

  if (args.command === "record-infra") {
    const facts = await resolveClientSafeInfraFacts(target)
    await store.recordInfra(identity, facts)
    console.log(`release ${identity.sourceCommit}: recorded ${Object.keys(facts).length} client-safe infra facts`)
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

