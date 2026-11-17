// @vitest-environment node
/**
 * The pipeline's tasks under the runtime over the fake chain: which pass reads the self window,
 * and when the deposits count as replayed.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveSelfSipaSecret, epochDay, selfSipaNonce } from "@obsidion/sdk"
import { createCatchUp } from "../../../src/engine/catchUp"
import { createMilestones } from "../../../src/engine/milestones"
import { startRuntime } from "../../../src/engine/runtime"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"
import { deriveSelfSipaKey } from "../../../src/oxide/oxideAccountKeys"
import { sipaPipeline } from "../../../src/oxide/sipaTasks"
import {
  CAP,
  DAI,
  L2_TOKEN,
  MSK,
  NETWORK,
  pipelineWorld,
  RECIPIENT,
  RECOVERY_ACCOUNT,
  TUPLE,
  type PipelineWorld,
} from "./world"

const KEY = deriveSelfSipaKey(MSK)

/** The world's one bridge as the page's deployment table reads it. */
const TABLE: OxideDeploymentTable = (() => {
  const tuple = {
    ...TUPLE,
    version: "v6.0.0",
    gitSha: "",
    timestamp: "2026-10-14T00:00:00.000Z",
    deployedAt: "2026-10-14T00:00:00.000Z",
    underlying: DAI,
    enclaveUrl: "https://enclave.example/rpc",
    pcr0: "",
  } as OxideEnvTuple
  const deployment = deploymentOfTuples([tuple])
  const terms = { sweepTip: 10n ** 17n, beneficiaryFee: 0n }
  return {
    deployment,
    rows: deployment.bridges.map((bridge) => ({
      bridge,
      intents: { deposit: terms, registration: terms },
      txAmountCap: CAP,
    })),
  }
})()

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.restoreAllMocks()
})

/** The account's pipeline over `w`, its tasks running once the test marks the first balance. */
function pipelineOn(w: PipelineWorld, discovery: Promise<void> = Promise.resolve()) {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const catchUp = createCatchUp()
  const milestones = createMilestones({ catchUp, sinceLoad: () => performance.now() })
  const visible = memoryStore(true).readonly
  const reports = { syncFailed: vi.fn(), swept: vi.fn() }
  const tuple = { read: async () => TUPLE }
  const page = {
    config: { l1ChainId: 31337, network: "sandbox" },
    chain: {
      oxideTuple: tuple,
      deploymentTable: { read: async () => TABLE },
      tokenMetadata: () => ({ read: async () => ({ symbol: "DAI", decimals: 18 }) }),
      txAmountCap: () => ({ read: async () => CAP }),
    },
    client: () => w.l1.client,
  }
  const tokenService = w.l2.tokenService(L2_TOKEN)
  const pipeline = sipaPipeline({
    store: w.store,
    registrationScheduleFor: () => undefined,
    tokenServiceFor: async (_account, l2Token) => w.l2.tokenService(l2Token) as never,
    reports,
    db: w.db,
    wallet: fixed("wallet", { ...w.l2.wallet, node: w.l2.node, networkId: NETWORK } as never),
    keys: fixed("keys", {
      msk: MSK,
      stealthKey: w.stealth,
      recipient: RECIPIENT,
      recoveryAccount: RECOVERY_ACCOUNT,
    } as never),
    discovery: () => ({ ready: () => discovery } as never),
    deployments: () => ({ read: async () => [] } as never),
    account: fixed("account", {} as never),
    token: fixed("token", tokenService as never),
    milestones,
    visible,
    catchUp,
    custody: memoryStore(false).readonly,
    refreshBalance: async () => {},
    wakeBroadcasts: () => {},
    upgrades: { directBatches: async () => [] },
    page: page as never,
  })
  const runtime = startRuntime([pipeline.check, pipeline.scan, pipeline.claim], {
    db: w.db,
    milestones,
    visible,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  stops.push(
    () => runtime.stop(),
    () => milestones.stop(),
  )
  const tupleReads = vi.spyOn(tuple, "read")
  return { pipeline, runtime, milestones, reports, tupleReads, tokenService }
}

/** The account's own address at `day`'s `slot`, and its broadcast's event, as discovery reads it. */
async function ownSlot(w: PipelineWorld, day: number, slot: number) {
  const sipa = await w.derive(deriveSelfSipaSecret(KEY, day, selfSipaNonce(slot)))
  return { ...sipa, publish: () => w.l2.emit(L2_TOKEN, RECIPIENT, sipa) }
}

describe("sipaPipeline over the fake chain", () => {
  it("runs neither the full pass nor the claim before the first balance", async () => {
    const w = await pipelineWorld()
    const h = pipelineOn(w)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(h.tupleReads).not.toHaveBeenCalled()
    expect(w.l2.eventReads).toBe(0)

    h.milestones.mark("firstBalance")
    await h.runtime.wake(h.pipeline.scan)
    await h.runtime.wake(h.pipeline.claim)
    expect(w.l2.eventReads).toBeGreaterThan(0)
    expect(h.milestones.reached("depositsReplayed")).toBe(true)
  })

  it("marks the deposits replayed only once a full pass and a claim both ran clean", async () => {
    const w = await pipelineWorld()
    let ready!: () => void
    const h = pipelineOn(w, new Promise((resolve) => (ready = resolve)))
    h.milestones.mark("firstBalance")
    // The full pass waits for the PXE's discovery; the claim runs without it.
    await h.runtime.wake(h.pipeline.claim)
    expect(h.tupleReads).toHaveBeenCalled()
    expect(w.l2.eventReads).toBe(0)
    expect(h.milestones.reached("depositsReplayed")).toBe(false)

    ready()
    await h.runtime.wake(h.pipeline.scan)
    await h.runtime.wake(h.pipeline.claim)
    expect(h.milestones.reached("depositsReplayed")).toBe(true)
  })

  it("holds the deposits replayed while a claim fails, and reports the failing sync once", async () => {
    const w = await pipelineWorld()
    const paid = await w.announced(1)
    w.pay(paid.address, 25n * 10n ** 18n)
    w.sweep(paid, 0n)
    await w.scan()
    for (const r of await w.records())
      for (const s of r.pendingSweeps ?? []) w.l2.settle(s.messageKey)
    w.l2.claimError = () => new Error("claim reverted")
    const h = pipelineOn(w)
    h.milestones.mark("firstBalance")
    await h.runtime.wake(h.pipeline.scan)
    await h.runtime.wake(h.pipeline.claim)
    expect(h.milestones.reached("depositsReplayed")).toBe(false)
    expect(h.reports.syncFailed).toHaveBeenCalledOnce()

    w.l2.claimError = () => undefined
    await h.runtime.wake(h.pipeline.claim)
    expect(h.milestones.reached("depositsReplayed")).toBe(true)
    expect(w.l2.claims).toHaveLength(1)
    // A clean run arms the report again without reporting.
    expect(h.reports.syncFailed).toHaveBeenCalledOnce()
  })

  it("finds a paid address no device published in the full pass's self window, not in passFor", async () => {
    const w = await pipelineWorld()
    const shown = epochDay(Math.floor(Date.now() / 1000)) - 1
    for (const slot of [0, 1, 2, 3]) (await ownSlot(w, shown, slot)).publish()
    const lost = await ownSlot(w, shown, 4)
    w.pay(lost.address, 25n * 10n ** 18n)
    const h = pipelineOn(w)

    const passed = await h.pipeline.passFor(RECIPIENT, async () => h.tokenService as never)
    expect(passed.scanned).toMatchObject({ discovered: 4, resolverFunded: 0 })
    expect(await w.get(lost.address)).toBeUndefined()

    h.milestones.mark("firstBalance")
    await h.runtime.wake(h.pipeline.scan)
    expect(await w.get(lost.address)).toMatchObject({
      amount: "25",
      slot: { day: shown, nonce: selfSipaNonce(4) },
    })
  })
})
