import { createHash, randomUUID } from "node:crypto"
import { fingerprintUnits } from "./fingerprint.ts"
import { createStore, packOutputs, restoreOutputs } from "./store.ts"
import type { Store } from "./store.ts"
import type { Envelope, Options, Plan, Receipt, Script, Unit } from "./types.ts"

const maxAge = 7 * 24 * 60 * 60_000
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const resultPath = (unit: Unit) => `results/${unit.key}.json`
const quarantinePath = (unit: Unit) => `failures/${unit.key}`
const artifactPath = (digest: string) => `artifacts/${digest}.gz`
const json = (bytes: Buffer | null | undefined): unknown => {
  try {
    return JSON.parse(bytes?.toString("utf8") ?? "")
  } catch {
    return undefined
  }
}

export function trustedWriter(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.GITHUB_ACTIONS !== "true") return env.CI_CACHE_WRITE === "true" && !env.CI
  if (env.CI_CACHE_WRITE !== "true") return false
  if (env.GITHUB_EVENT_NAME === "push") return /^refs\/heads\/(main|next|alpha)$/.test(env.GITHUB_REF ?? "")
  return (
    env.GITHUB_EVENT_NAME === "schedule" &&
    Boolean(env.CI_CACHE_DEFAULT_BRANCH) &&
    env.GITHUB_REF === `refs/heads/${env.CI_CACHE_DEFAULT_BRANCH}`
  )
}

export function validReceipt(value: unknown, unit: Pick<Unit, "id" | "key">, now = Date.now()): value is Receipt {
  if (!value || typeof value !== "object") return false
  const receipt = value as Partial<Receipt>
  return (
    receipt.version === 1 &&
    receipt.status === "passed" &&
    receipt.id === unit.id &&
    receipt.key === unit.key &&
    typeof receipt.completedAt === "number" &&
    Number.isFinite(receipt.completedAt) &&
    receipt.completedAt <= now + 60_000 &&
    now - receipt.completedAt < maxAge &&
    typeof receipt.executionId === "string" &&
    Boolean(receipt.executionId) &&
    (receipt.artifact === null || /^[a-f0-9]{64}$/.test(receipt.artifact ?? ""))
  )
}

function remainingPlan(plan: Plan, units: Unit[]): Plan {
  const byId = new Map(units.map((unit) => [unit.id, unit]))
  const execution = structuredClone(plan)
  const packageMiss = units.some((unit) => !unit.capability && !unit.hit)
  for (const script of ["build", "test", "typecheck"] as const) {
    execution.tasks[script] = plan.tasks[script].filter((task) => {
      const unit = byId.get(`${task.package}:${script}`)
      const needsBuildOutputs = script === "build" && packageMiss && unit?.outputs === null
      return !unit?.hit || needsBuildOutputs
    })
  }
  execution.capabilities.packageTasks = Object.values(execution.tasks).some((tasks) => tasks.length > 0)
  for (const unit of units.filter((unit) => unit.capability)) execution.capabilities[unit.capability!] = !unit.hit
  execution.capabilities.sandbox = Object.entries(execution.capabilities).some(
    ([name, enabled]) => name.startsWith("sandbox") && name !== "sandbox" && enabled,
  )
  return execution
}

export async function prepareCachePlan(plan: Plan, options: Options): Promise<Envelope> {
  const { store = createStore(), fresh = false, observe = false, now = Date.now() } = options
  const units = fingerprintUnits(plan, options)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(8, units.length) }, async () => {
      while (next < units.length) {
        const unit = units[next++]
        if (!unit.cacheable) continue
        const receipt = json(await store.read(resultPath(unit)))
        const artifactBuild = unit.script === "build" && Boolean(unit.outputs?.length)
        unit.wouldHit = validReceipt(receipt, unit, now) && (await store.read(quarantinePath(unit))) === null
        unit.hit = Boolean(
          unit.wouldHit && !observe && (!fresh || (artifactBuild && (receipt as Receipt).artifact !== null)),
        )
        if (unit.wouldHit) unit.receipt = receipt as Receipt
      }
    }),
  )
  return {
    version: 1,
    plan,
    units,
    context: options.context ?? null,
    fresh,
    observe,
    executionId: randomUUID(),
    executionPlan: remainingPlan(plan, units),
  }
}

function assertEnvelope(envelope: Envelope): void {
  if (
    envelope?.version !== 1 ||
    envelope.plan?.version !== 6 ||
    !Array.isArray(envelope.units) ||
    !envelope.executionId
  )
    throw new Error("unsupported CI cache plan")
}

async function saveResult(unit: Unit, store: Store, options: Options): Promise<void> {
  if (!unit.cacheable || (await store.read(quarantinePath(unit))) !== null) return
  let artifact: string | null = null
  if (unit.script === "build" && unit.outputs?.length && !options.resultsOnly) {
    try {
      const bytes = packOutputs(options.root, unit.outputs)
      artifact = sha256(bytes)
      if (!(await store.write(artifactPath(artifact), bytes))) return
    } catch (error) {
      console.warn(`CI cache: ${unit.id} outputs unavailable: ${String(error)}`)
      return
    }
  }
  const receipt: Receipt = {
    version: 1,
    status: "passed",
    id: unit.id,
    key: unit.key,
    completedAt: options.now ?? Date.now(),
    artifact,
    evidence: options.evidence ?? {},
    executionId: options.executionId ?? randomUUID(),
  }
  await store.write(resultPath(unit), Buffer.from(JSON.stringify(receipt)))
}

// Quarantine is monotonic: delayed success can never clear known failure evidence.
async function quarantine(unit: Unit, store: Store): Promise<void> {
  if (unit.cacheable) await store.write(quarantinePath(unit), Buffer.from("failed"))
}

export async function executeCachedPlan(
  envelope: Envelope,
  execute: (plan: Plan) => Promise<void>,
  options: Options,
): Promise<Plan> {
  assertEnvelope(envelope)
  const store = options.store ?? createStore()
  const current = fingerprintUnits(envelope.plan, options)
  const units = current.map((unit): Unit => {
    const prior = envelope.units.find((entry) => entry.id === unit.id)
    const fresh = options.fresh || envelope.fresh
    const reusableBuild = unit.script === "build" && Boolean(unit.outputs?.length && prior?.receipt?.artifact)
    return {
      ...unit,
      hit: Boolean(
        !options.observe &&
        !envelope.observe &&
        (!fresh || reusableBuild) &&
        unit.cacheable &&
        prior?.key === unit.key &&
        prior.hit &&
        validReceipt(prior.receipt, unit),
      ),
      receipt: prior?.receipt,
    }
  })
  for (const unit of units.filter((unit) => unit.hit)) {
    if ((await store.read(quarantinePath(unit))) !== null) unit.hit = false
    if (!unit.hit || unit.script !== "build" || !unit.outputs?.length) continue
    try {
      const artifact = unit.receipt!.artifact!
      if (!artifact) throw new Error("result-only build needs local outputs")
      const bytes = await store.read(artifactPath(artifact))
      if (!bytes || sha256(bytes) !== artifact) throw new Error("missing or corrupt artifact")
      restoreOutputs(options.root, unit.outputs, bytes)
    } catch (error) {
      unit.hit = false
      console.warn(`CI cache: rebuilding ${unit.id}: ${String(error)}`)
    }
  }
  const execution = remainingPlan(envelope.plan, units)
  const publish = options.publishStore ?? store
  for (const script of ["build", "test", "typecheck"] as Script[]) {
    const tasks = execution.tasks[script]
    if (!tasks.length) continue
    try {
      await execute({ ...execution, tasks: { build: [], test: [], typecheck: [], [script]: tasks } })
    } catch (error) {
      for (const task of tasks) {
        const unit = units.find((entry) => entry.id === `${task.package}:${script}`)
        if (unit) await quarantine(unit, publish)
      }
      throw error
    }
    const after = fingerprintUnits(envelope.plan, options)
    for (const task of tasks) {
      const unit = units.find((entry) => entry.id === `${task.package}:${script}`)
      const latest = after.find((entry) => entry.id === unit?.id)
      if (unit?.cacheable && latest?.cacheable && unit.key === latest.key)
        await saveResult(unit, publish, { ...options, executionId: envelope.executionId })
    }
  }
  return execution
}

async function promoteStagedResult(unit: Unit, envelope: Envelope, options: Options, store: Store): Promise<void> {
  if (!options.publishStore || (await store.read(quarantinePath(unit))) !== null) return
  const receipt = json(await options.publishStore.read(resultPath(unit)))
  if (!validReceipt(receipt, unit, options.now) || receipt.executionId !== envelope.executionId) return
  if (unit.script === "build" && unit.outputs?.length) {
    if (!receipt.artifact && !options.resultsOnly) return
    if (receipt.artifact) {
      const bytes = await options.publishStore.read(artifactPath(receipt.artifact))
      if (!bytes || sha256(bytes) !== receipt.artifact || !(await store.write(artifactPath(receipt.artifact), bytes)))
        return
    }
  }
  await store.write(resultPath(unit), Buffer.from(JSON.stringify(receipt)))
}

export async function recordResults(
  envelope: Envelope,
  results: Record<string, string>,
  options: Options,
): Promise<void> {
  assertEnvelope(envelope)
  const store = options.store ?? createStore()
  for (const unit of envelope.units) {
    if (!unit.cacheable) continue
    const group = unit.capability === "postgres" ? "postgres" : unit.capability ? "sandbox" : "packageTasks"
    if (results[group] === "failure" || results[group] === "cancelled") await quarantine(unit, store)
    else if (!unit.hit && results[group] === "success") {
      if (unit.capability) await saveResult(unit, store, { ...options, executionId: envelope.executionId })
      else await promoteStagedResult(unit, envelope, options, store)
    }
  }
}
