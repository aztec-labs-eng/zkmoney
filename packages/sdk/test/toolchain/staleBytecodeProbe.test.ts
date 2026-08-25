/**
 * T2b — can a client and node at beta.25 use a contract artifact compiled at beta.22?
 *
 * This is the necessary condition for the review doc's open item #2 ("bundle the last N escrow
 * artifacts"): if the current stack cannot load, publish, prove and land old-pin bytecode, no
 * client-side fix for class-id drift exists and draining is the only lever.
 *
 * Outcomes are recorded per boundary rather than as a single pass/fail, because *where* it
 * breaks decides whether it is fixable — an artifact-schema rejection is a client-format
 * problem, a proving failure is not.
 *
 * The beta.25 probe is the control and gates interpretation: a beta.22 failure at boundary N
 * only means something if the beta.25 probe cleared boundary N. Otherwise the ladder itself is
 * broken and the run says nothing about old artifacts.
 *
 * Prerequisites: a 5.2.0 sandbox, and both probes built by their own pin's `aztec compile`.
 */

import { beforeAll, describe, expect, it } from "vitest"
import { readFileSync, writeFileSync, mkdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"

import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { Contract } from "@aztec/aztec.js/contracts"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

import { setupTest } from "../utils/helper"
import { DEFAULT_ACCOUNT_INDEX } from "../utils/constants"

const __dirname = dirname(fileURLToPath(import.meta.url))
const TOOLCHAIN_DIR = resolve(__dirname, "../fixtures/toolchain")
const RECORDS_DIR = resolve(TOOLCHAIN_DIR, "records")

/** The ladder, in the order a client hits it. Recorded individually. */
type Boundary =
  | "artifact_load"
  | "class_from_artifact"
  | "register_class"
  | "deploy_simulate"
  | "deploy_send_and_mine"
  | "call_simulate"
  | "call_prove_and_send"

interface BoundaryResult {
  phase: Boundary
  status: "ok" | "failed"
  error?: string
}

interface ProbeRun {
  pin: string
  boundaries: BoundaryResult[]
  lastCleared: Boundary | null
  classId?: string
  address?: string
}

async function runProbe(pin: "beta22" | "beta25", ctx: Awaited<ReturnType<typeof setupTest>>) {
  const artifactPath = resolve(
    TOOLCHAIN_DIR,
    `probe-${pin}/target/toolchain_probe-ToolchainProbe.json`,
  )
  const run: ProbeRun = { pin, boundaries: [], lastCleared: null }

  const step = async <T>(phase: Boundary, fn: () => Promise<T> | T): Promise<T | undefined> => {
    if (run.boundaries.some((b) => b.status === "failed")) return undefined
    try {
      const out = await fn()
      run.boundaries.push({ phase, status: "ok" })
      run.lastCleared = phase
      return out
    } catch (e) {
      run.boundaries.push({ phase, status: "failed", error: String((e as Error)?.message ?? e) })
      return undefined
    }
  }

  const deployer = ctx.accounts[DEFAULT_ACCOUNT_INDEX]!
  const fee = { fee: { paymentMethod: ctx.sponsoredFeePaymentMethod } }

  const artifact = await step("artifact_load", () =>
    loadContractArtifact(JSON.parse(readFileSync(artifactPath, "utf-8"))),
  )
  if (!artifact) return run

  const contractClass = await step("class_from_artifact", () => getContractClassFromArtifact(artifact))
  if (contractClass) run.classId = contractClass.id.toString()

  await step("register_class", () => ctx.wallet.registerContractClass(artifact))

  const deployMethod = await step("deploy_simulate", async () => {
    const d = Contract.deploy(ctx.wallet, artifact, [])
    await d.simulate({ from: deployer.getAddress(), ...fee })
    return d
  })
  if (!deployMethod) return run

  // `send()` in this SDK proves, submits and waits, returning the deployed contract —
  // there is no separate `.deployed()` step to await.
  const deployed = await step("deploy_send_and_mine", async () => {
    const result = await deployMethod.send({ from: deployer.getAddress(), ...fee })
    return result.contract
  })
  if (!deployed) return run
  run.address = deployed.address.toString()

  await step("call_simulate", () =>
    deployed.methods.ping().simulate({ from: deployer.getAddress(), ...fee }),
  )

  await step("call_prove_and_send", () =>
    deployed.methods.ping().send({ from: deployer.getAddress(), ...fee }),
  )
  return run
}

describe("T2b: beta.22 bytecode on a beta.25 stack", () => {
  let ctx: Awaited<ReturnType<typeof setupTest>>
  const runs: Record<string, ProbeRun> = {}

  beforeAll(async () => {
    ctx = await setupTest()
  }, 300_000)

  it("beta.25 probe clears the ladder (control)", async () => {
    runs.beta25 = await runProbe("beta25", ctx)
    console.log("[T2b beta25]", JSON.stringify(runs.beta25.boundaries, null, 2))
    // If the control cannot clear the ladder, nothing the beta.22 run does is interpretable.
    expect(runs.beta25.lastCleared).toBe("call_prove_and_send")
  }, 600_000)

  it("records how far the beta.22 probe gets", async () => {
    runs.beta22 = await runProbe("beta22", ctx)
    console.log("[T2b beta22]", JSON.stringify(runs.beta22.boundaries, null, 2))

    const controlCleared = new Set(
      (runs.beta25?.boundaries ?? []).filter((b) => b.status === "ok").map((b) => b.phase),
    )
    const failure = runs.beta22.boundaries.find((b) => b.status === "failed")
    const verdict = !failure
      ? "beta22_cleared_all"
      : controlCleared.has(failure.phase)
        ? "foreign_artifact_incompatible"
        : "harness_error"

    mkdirSync(RECORDS_DIR, { recursive: true })
    writeFileSync(
      resolve(RECORDS_DIR, "t2b-probe.json"),
      JSON.stringify(
        {
          verdict,
          failed_at: failure?.phase ?? null,
          failure_error: failure?.error ?? null,
          node_version: await ctx.node.getNodeVersion?.().catch(() => undefined),
          chain_id: (await ctx.node.getNodeInfo()).l1ChainId,
          rollup_version: (await ctx.node.getNodeInfo()).rollupVersion,
          runs,
        },
        null,
        2,
      ),
    )
    console.log(`[T2b] verdict=${verdict} failed_at=${failure?.phase ?? "none"}`)
    // The beta.22 outcome is the experiment — recorded, never asserted.
    expect(runs.beta22.boundaries.length).toBeGreaterThan(0)
  }, 600_000)
})
