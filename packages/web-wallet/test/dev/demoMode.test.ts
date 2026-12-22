import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaylinkTransaction } from "@obsidion/front-core"
import type { Hex } from "viem"
import type { WebWalletConfig } from "../../src/config/env"
import type { Page } from "../../src/app/sessionDeps"
import type { DemoMode } from "../../src/dev/demoFlag"
import { DEMO_ROLLUP } from "../../src/platform/storage/rollupStorage"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../../src/platform/storage/walletStorage"
import { sandboxProfile } from "../fixtures/sandboxProfile"
import { closeSession } from "../../src/session/currentSession"
import { testWalletDbs } from "../support/fakeWalletDb"
import { closeTestSession } from "../support/page"
import { testErrors } from "../support/errors"
const pace = createPace()

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const originalFetch = globalThis.fetch

vi.mock("../../src/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/env")>()
  const { custom } = await import("viem")
  return {
    ...actual,
    l1Transport: (config: { l1RpcUrl: string }) =>
      custom({
        request: async ({ method, params }) => {
          const response = await fetch(config.l1RpcUrl, {
            method: "POST",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          })
          const { result, error } = await response.json()
          if (error) throw new Error(error.message)
          return result
        },
      }),
  }
})

const injected = () =>
  window.ethereum as unknown as {
    request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
  }

let config: WebWalletConfig
let seeded: Page
const pages: Page[] = []
let demo: DemoMode
const seededSession = () => seeded.current.open.get()!
async function bootConfig() {
  const { resolveBootConfig } = await import("../../src/config/env")
  const { demoBootInput } = await import("../../src/dev/demoProfile")
  const boot = await resolveBootConfig(demoBootInput({}))
  config = boot.config
  return boot
}

async function seed(scenario: string, now?: () => number): Promise<boolean> {
  const boot = await bootConfig()
  const { seedDemo } = await import("../../src/dev/seedDemo")
  const page = await seedDemo(scenario as never, boot, demo, testErrors(), { now })
  if (page) pages.push((seeded = page))
  return page !== null
}

function travel(ms: number) {
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + ms)
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState({}, "", "/")
  vi.spyOn(console, "info").mockImplementation(() => {})
  demo = (await import("../../src/dev/demoFlag")).createDemoMode()
})

async function depositRecords() {
  const { loadRecords } = await import("@obsidion/front-core")
  return [...(await loadRecords(seededSession().sipaDeposits.view))]
}

async function withdrawalStore() {
  const store = seededSession().withdrawals
  await store.ready
  return store
}

afterEach(async () => {
  closeTestSession()
  for (const page of pages.splice(0)) closeSession(page.current)
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe("demo flag", () => {
  const reload = async () => (await import("../../src/dev/demoFlag")).createDemoMode()

  it("activates on ?demo=<scenario>", async () => {
    window.history.replaceState({}, "", "/?demo=activity")
    expect(demo.scenario()).toBe("activity")
    expect(demo.active()).toBe(true)
  })

  it("picks the flagship scenario for a bare ?demo", async () => {
    window.history.replaceState({}, "", "/?demo")
    expect(demo.scenario()).toBe("recovery")
  })

  it("boots the real app on an unknown scenario", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    window.history.replaceState({}, "", "/?demo=nope")
    expect(demo.active()).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it("stays on after in-app navigation drops the query string", async () => {
    window.history.replaceState({}, "", "/?demo=recovery")
    expect(demo.scenario()).toBe("recovery")
    window.history.replaceState({}, "", "/activity")
    expect(demo.scenario()).toBe("recovery")
  })

  it("survives a reload of a route that carries no query string", async () => {
    window.history.replaceState({}, "", "/?demo=activity")
    expect(demo.scenario()).toBe("activity")
    window.history.replaceState({}, "", "/activity")
    expect((await reload()).scenario()).toBe("activity")
  })

  it("clears on ?demo=off", async () => {
    window.history.replaceState({}, "", "/?demo=recovery")
    expect(demo.scenario()).toBe("recovery")
    window.history.replaceState({}, "", "/?demo=off")
    expect((await reload()).scenario()).toBe(null)
  })
})

describe("explorer links", () => {
  const l1TxUrl = async () =>
    (await import("../../src/ui/parts/detailRows")).l1Links({
      config: (await bootConfig()).config,
      demo,
    }).l1TxUrl

  it("links L1 hashes in demo mode, where the chain carries no explorer", async () => {
    window.history.replaceState({}, "", "/?demo=activity")
    expect((await l1TxUrl())("0xabc")).toBe("https://sepolia.etherscan.io/tx/0xabc")
  })

  it("leaves the hash bare off demo when the chain carries no explorer", async () => {
    const { config } = await bootConfig()
    expect(config.l1Chain.blockExplorers).toBeUndefined()
    expect((await l1TxUrl())("0xabc")).toBeUndefined()
  })

  it("links L2 hashes in demo mode at the local node", async () => {
    window.history.replaceState({}, "", "/?demo=activity")
    await bootConfig()
    const { l2TxUrl } = await import("../../src/lib/explorer")
    expect(l2TxUrl(config.network, config.nodeUrl, "0xabc")).toContain("/tx-effects/0xabc")
  })
})

async function entered() {
  const { enteredIdentity } = await import("../../src/session/account")
  const { identity, device, page } = seededSession()
  await identity.ready
  return enteredIdentity(identity.get(), device.get().passkeyMap, page.config.rpId)
}

async function saveAlice() {
  const { openDatabase, readIdentity, stageIdentity } = await import("@obsidion/front-core")
  const { opfsBackend } = await import("../../src/platform/storage/walletStorage")
  const { namespaceOf } = await import("../../src/session/session")
  const db = openDatabase(opfsBackend)
  const { prefix } = namespaceOf("alice-storage")
  await db.write(async (w) => {
    w.put("webwallet.storageId", "alice-storage")
    stageIdentity(w, prefix, { handle: "alice", address: `0x${"a1".repeat(32)}`, claimedAt: 1 })
  })
  return () => readIdentity(db.scoped(prefix))
}

describe("seeded session", () => {
  it("keeps onboarding identity-free without replacing the provider", async () => {
    const provider = { request: vi.fn() }
    const originalProvider = Object.getOwnPropertyDescriptor(window, "ethereum")
    Object.defineProperty(window, "ethereum", { value: provider, configurable: true })
    try {
      const fetchBefore = vi.fn(async () => new Response("{}"))
      globalThis.fetch = fetchBefore
      window.history.replaceState({}, "", "/?demo=onboarding")
      await seed("onboarding")
      const { loadDepositTokens } = await import("@obsidion/front-core")
      const { DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")
      expect(seededSession().identity.get().value).toBeNull()
      expect(window.ethereum).toBe(provider)
      expect(await seeded.chain.oxideTuple.read()).toEqual(DEMO_OXIDE_TUPLE)
      expect((await loadDepositTokens(seeded)).options.map((t) => t.symbol)).toEqual([
        "DAI",
        "USDC",
        "USDT",
      ])
      expect(fetchBefore).not.toHaveBeenCalled()
      await fetch("https://elsewhere.invalid/")
      expect(fetchBefore).toHaveBeenCalledWith("https://elsewhere.invalid/", undefined)
      expect(provider.request).not.toHaveBeenCalled()
    } finally {
      if (originalProvider) Object.defineProperty(window, "ethereum", originalProvider)
      else delete window.ethereum
    }
  })

  it.each(["recovery", "activity", "fresh", "empty"])(
    "opens the wallet route gate for the %s scenario",
    async (scenario) => {
      await seed(scenario)
      expect((await entered())?.handle).toBe("demo")
      expect(seededSession().auth.isUnlocked()).toBe(true)
    },
  )

  it("prints a help block covering every query demo mode understands", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    await seed("fresh")
    const { DEMO_SCENARIOS } = await import("../../src/dev/demoFlag")
    const help = info.mock.calls
      .map(([line]) => String(line))
      .find((l) => l.includes("URL queries"))!

    expect(help).toBeDefined()
    for (const scenario of DEMO_SCENARIOS) expect(help).toContain(`?demo=${scenario}`)
    expect(help).toContain("?demo=off")
    expect(help).toContain("sessionStorage")
    expect(help).not.toContain("(no description)")
  })

  it("seeds the named balance the home figure hydrates from", async () => {
    await seed("fresh")
    const { loadRecords, selectEntry } = await import("@obsidion/front-core")
    const { DEMO_BALANCE_RAW, DEMO_COMPLETE_ADDRESS, DEMO_L2_TOKEN } = await import(
      "../../src/dev/demoFixtures"
    )
    const { balanceStore } = seededSession()
    const scope = `${config.network}:${DEMO_COMPLETE_ADDRESS}`
    await loadRecords(balanceStore!.view)
    expect(selectEntry(balanceStore!.view.get(), scope, DEMO_L2_TOKEN)).toMatchObject({
      atomic: DEMO_BALANCE_RAW,
      symbol: "DAI",
    })
  })

  it("seeds the empty scenario with a known zero balance and no transactions", async () => {
    await seed("empty")
    const { loadRecords, selectEntry } = await import("@obsidion/front-core")
    const { DEMO_COMPLETE_ADDRESS, DEMO_L2_TOKEN } = await import("../../src/dev/demoFixtures")
    const scope = `${config.network}:${DEMO_COMPLETE_ADDRESS}`
    const { balanceStore } = seededSession()
    await loadRecords(balanceStore!.view)
    expect(selectEntry(balanceStore!.view.get(), scope, DEMO_L2_TOKEN)?.atomic).toBe(0n)
    expect(await seededSession().transfers.all()).toEqual([])
  })

  it("leaves the fresh scenario with nothing in the feed", async () => {
    await seed("fresh")
    expect(await depositRecords()).toEqual([])
    expect((await withdrawalStore()).list.get().records).toEqual([])
    expect(await seededSession().transfers.all()).toEqual([])
  })
})

describe("existing wallet guard", () => {
  it("refuses to seed over an identity already in the demo partition and boots the real app", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    window.history.replaceState({}, "", "/?demo=recovery")
    expect(demo.scenario()).toBe("recovery")

    await openWalletStore(DEMO_ROLLUP, { persistent: false })
    const alice = await saveAlice()
    localStorage.setItem("obsidion.marker", "untouched")

    expect(await seed("recovery")).toBe(false)

    expect(error).toHaveBeenCalledWith(expect.stringContaining("refusing to seed"))
    expect((await alice())?.handle).toBe("alice")
    expect(localStorage.getItem("obsidion.marker")).toBe("untouched")
    expect(demo.active()).toBe(false)
    expect(sessionStorage.getItem("webwallet.demo")).toBe(null)
  })

  it("seeds beside a real rollup's identity without reading or touching it", async () => {
    window.history.replaceState({}, "", "/?demo=recovery")
    const rollup = sandboxProfile().shared.rollupVersion
    await closeWalletStore()
    await openWalletStore(rollup, { persistent: true })
    await saveAlice()
    await walletStorage.flush()
    const saved = () =>
      [...testWalletDbs().db(rollup).state].filter(([k]) => k.includes("identity"))
    const real = saved()
    expect(real).toHaveLength(2)

    expect(await seed("recovery")).toBe(true)

    expect(saved()).toEqual(real)
    expect(seededSession().identity.get().value?.handle).not.toBe("alice")
  })

  it("refuses on a passkey from an onboarding that never claimed a handle", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    window.history.replaceState({}, "", "/?demo=recovery")
    await bootConfig()
    const { WebPasskeyIdentityMap } = await import("../../src/platform/auth/WebPasskeyIdentityMap")
    const { openDatabase } = await import("@obsidion/front-core")
    const { opfsBackend } = await import("../../src/platform/storage/walletStorage")
    await new WebPasskeyIdentityMap(openDatabase(opfsBackend), config.rpId, () =>
      Date.now(),
    ).upsert({
      credentialId: "alice-credential",
      l2Address: `0x${"a1".repeat(32)}`,
      pubkey: "ff".repeat(64),
      isMskRoot: true,
    })
    localStorage.setItem("obsidion.marker", "untouched")

    expect(await seed("recovery")).toBe(false)

    expect(error).toHaveBeenCalledWith(expect.stringContaining("refusing to seed"))
    expect(localStorage.getItem("obsidion.marker")).toBe("untouched")
    expect(demo.active()).toBe(false)
  })

  it("reseeds over its own identity from a prior visit", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await seed("fresh")).toBe(true)
    vi.resetModules()
    await seed("recovery")
    expect((await entered())?.handle).toBe("demo")
    expect(error).not.toHaveBeenCalled()
  })
})

describe("recovery scenario", () => {
  const bySeed = <T>(records: { sipaAddress: string }[], read: (r: never) => T): T[] =>
    records
      .slice()
      .sort((a, b) => a.sipaAddress.localeCompare(b.sipaAddress))
      .map((r) => read(r as never))

  it("covers every branch of the recovery affordance", async () => {
    await seed("recovery")
    const { recoveryReasonFor } = await import("@obsidion/front-core")
    const records = await depositRecords()
    expect(records).toHaveLength(7)
    expect(bySeed(records, (r) => recoveryReasonFor(r, Date.now()))).toEqual([
      "unsweepable",
      "stuck",
      null,
      null,
      null,
      null,
      "unsweepable",
    ])
  })

  it("stamps the fee on every funded deposit, as the sync writes it", async () => {
    await seed("recovery")
    const { depositAmounts } = await import("@obsidion/front-core")
    const { DEMO_DEPOSIT_FEE } = await import("../../src/dev/fakeL1Rpc")
    const funded = (await depositRecords()).filter((r) => BigInt(r.amountAtomic) > 0n)
    expect(funded.length).toBeGreaterThan(0)
    expect(funded.every((r) => r.fee === DEMO_DEPOSIT_FEE.toString())).toBe(true)
    expect(funded.every((r) => depositAmounts(r).feeAtomic === DEMO_DEPOSIT_FEE)).toBe(true)
  })

  it("offers the self-sweep exactly where the sweep can still land", async () => {
    await seed("recovery")
    const { canSelfSweep } = await import("@obsidion/front-core")
    expect(bySeed(await depositRecords(), (r) => canSelfSweep(r, Date.now()))).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ])
  })

  it("carries the manifest surface the sweep binds its CREATE2 args to", async () => {
    await seed("recovery")
    const { sweepManifestFrom } = await import("@obsidion/front-core")
    const tuple = await seeded.chain.oxideTuple.read()
    expect(sweepManifestFrom(tuple).sipaFactory).toBe(tuple.sipaFactory)
  })

  it("derives each recovery address from the record's own secret", async () => {
    await seed("recovery")
    const { Fr } = await import("@aztec-labs/aztec.js/fields")
    const { deriveRecoveryAddress } = await import("@obsidion/sdk")
    const { demoStealthKey } = await import("../../src/dev/demoFixtures")

    const records = await depositRecords()
    expect(records.every((record) => record.messageSecret)).toBe(true)
    for (const record of records) {
      const derived = deriveRecoveryAddress(
        demoStealthKey().publicKey,
        Fr.fromHexString(record.messageSecret),
      )
      expect(derived.toString()).toBe(record.recoveryAddress.toLowerCase())
    }
  })

  it("routes recovery through the injected wallet rather than the desktop bridge", async () => {
    const bridged = globalThis as { __ZKMONEY_DESKTOP_BRIDGE__?: unknown }
    delete window.ethereum
    bridged.__ZKMONEY_DESKTOP_BRIDGE__ = { l1SubmitPath: "/l1-submit" }
    try {
      const { isDesktopL1SubmitActive } = await import("../../src/platform/desktopBridge")
      expect(isDesktopL1SubmitActive()).toBe(true)
      await seed("recovery")
      expect(isDesktopL1SubmitActive()).toBe(false)
    } finally {
      delete bridged.__ZKMONEY_DESKTOP_BRIDGE__
    }
  })
})

describe("activity scenario", () => {
  it("seeds a mixed feed across every source the activity list reads", async () => {
    await seed("activity")

    const transactions = await seededSession().transfers.all()
    expect(transactions.map((tx) => tx.status)).toContain("failed")
    const { operations } = seededSession()
    const sends = (state: string) =>
      operations.view.get().records.filter((op) => op.kind === "send" && op.state === state)
    const unsent = () => sends("local")
    expect(sends("sent")).toHaveLength(1)
    expect(unsent()).toHaveLength(2)
    await operations.sweep(Date.now() - 60 * 60 * 1000)
    expect(unsent().map((op) => op.operationId)).toEqual(["demo-send-proving"])
    expect(await operations.get("demo-send-interrupted")).toMatchObject({
      state: "failed",
      cause: "interrupted",
    })
    expect((await withdrawalStore()).list.get().records.length).toBeGreaterThan(0)
    expect((await depositRecords()).length).toBeGreaterThan(0)
    expect(await seededSession().contacts?.all()).toHaveLength(7)

    const requests = seededSession().requests.view.get()
    expect(
      new Set(
        requests.filter((r) => r.status === "pending").map((r) => `${r.direction}:${r.kind}`),
      ),
    ).toEqual(new Set(["incoming:contact", "outgoing:contact", "outgoing:link"]))
    expect(requests.filter((r) => r.status !== "pending")).toHaveLength(4)
    for (const request of requests) {
      expect(request.networkId).toBe(config.network)
      expect(request.tokenDecimals).toBe(18)
      expect(request.amountAtomic).toMatch(/^\d+$/)
    }
  })

  it("writes a sender tag, never an address, on every receive", async () => {
    await seed("activity")
    const { validateAddress } = await import("@obsidion/front-core")
    const rows = (await seededSession().transfers.all()).filter(
      (tx) => tx.action === "receive",
    ) as { from?: string; senderL2Address?: string }[]

    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(validateAddress(row.from!)).toBe(false)
      expect(row.senderL2Address).toMatch(/^0x[0-9a-f]{64}$/)
    }
    const { STRANGER_ADDRESS, STRANGER_TAG } = await import("../../src/dev/demoFixtures")
    const stranger = rows.find((row) => row.senderL2Address === STRANGER_ADDRESS)!
    expect(validateAddress(STRANGER_ADDRESS)).toBe(true)
    expect(stranger.from).toBe(STRANGER_TAG)
  })

  it("seeds a creator link row for every recovery the detail modal can offer", async () => {
    await seed("activity")
    const { paylinkStatusFor } = await import("@obsidion/front-core")
    const { creatorLinkAction } = await import("@obsidion/front-core")
    const { DEMO_L2_ADDRESS } = await import("../../src/dev/demoFixtures")

    const { linkedActivity } = await import("@obsidion/front-core")
    const { transfers, paylinks, operations } = seededSession()
    const rows = (await linkedActivity(transfers, paylinks, operations)).filter(
      (tx) => tx.action === "Pay To Email",
    ) as PaylinkTransaction[]
    const nowSec = Math.floor(Date.now() / 1000)
    const offered = rows.map((row) =>
      creatorLinkAction(row, row.status, {
        nowSec,
        liveStatus: paylinkStatusFor(row, nowSec),
        account: DEMO_L2_ADDRESS,
      }),
    )
    expect(offered.filter((a) => a === "cancel")).toHaveLength(1)
    expect(offered.filter((a) => a === "reclaim")).toHaveLength(2)
    expect(
      rows
        .filter((_, i) => offered[i] === "reclaim")
        .map((r) => r.flavor)
        .sort(),
    ).toEqual(["direct", "email"])
    expect(offered.filter((a) => a === null)).toHaveLength(2)
    expect(rows.filter((r) => r.isClaimed)).toHaveLength(1)
    expect(rows.filter((r) => r.isRefunded)).toHaveLength(1)
    expect(rows.filter((r) => r.paylink)).toHaveLength(3)
    expect(rows.every((r) => (r.isClaimed || r.isRefunded ? !r.paylink : !!r.paylink))).toBe(true)
    expect(new Set(rows.map((r) => paylinkStatusFor(r, nowSec)))).toEqual(
      new Set(["awaitingClaim", "expired", "claimed", "refunded"]),
    )
  })

  it("seeds a deposit for every phase and exit affordance the feed can show", async () => {
    await seed("activity")
    const { depositAmounts, isSettledSipaPhase, isUnfundedSipaDeposit } = await import(
      "@obsidion/front-core"
    )
    const { recoveryReasonFor } = await import("@obsidion/front-core")
    const { canSelfSweep } = await import("@obsidion/front-core")
    const { DEMO_TX_AMOUNT_CAP } = await import("../../src/dev/fakeL1Rpc")
    const records = await depositRecords()

    const visible = records.filter((r) => !isUnfundedSipaDeposit(r))
    expect(records.length - visible.length).toBe(1)
    expect(new Set(visible.map((r) => r.phase))).toEqual(
      new Set(["claimed", "pendingClaim", "sweeping", "recoverable", "recovered"]),
    )
    expect(visible.filter((r) => canSelfSweep(r, Date.now()))).toHaveLength(1)
    expect(visible.filter((r) => recoveryReasonFor(r, Date.now()) === "stuck")).toHaveLength(1)
    const unsweepable = visible
      .filter((r) => recoveryReasonFor(r, Date.now()) === "unsweepable")
      .map((r) => depositAmounts(r))
    expect(unsweepable.filter((a) => a.grossAtomic <= a.feeAtomic)).toHaveLength(1)
    const overCap = unsweepable.filter((a) => a.grossAtomic - a.feeAtomic > DEMO_TX_AMOUNT_CAP)
    expect(overCap).toHaveLength(1)
    expect(overCap[0].netAtomic).toBeGreaterThan(0n)
    const recovered = visible.find((r) => r.phase === "recovered")!
    expect(isSettledSipaPhase(recovered.phase)).toBe(true)
    expect(recoveryReasonFor(recovered, Date.now())).toBeNull()
    const pending = visible.find((r) => r.phase === "pendingClaim")!
    expect(isSettledSipaPhase(pending.phase)).toBe(false)
    expect(recoveryReasonFor(pending, Date.now())).toBeNull()
    expect(canSelfSweep(pending, Date.now())).toBe(false)
    expect(depositAmounts(pending).netAtomic).toBeGreaterThan(0n)
    expect(depositAmounts(pending).grossAtomic - depositAmounts(pending).netAtomic).toBe(
      depositAmounts(pending).feeAtomic,
    )
    expect(pending.inboxIndex).toBeTruthy()
    expect(visible.some((r) => r.endTime)).toBe(true)
    expect(visible.some((r) => r.fundingTxHash)).toBe(true)
    expect(visible.some((r) => r.sweepTxHash)).toBe(true)
    expect(visible.some((r) => r.recoveryTxHash)).toBe(true)
  })

  it("seeds a withdrawal for every phase the feed can show", async () => {
    await seed("activity")
    const records = (await withdrawalStore()).list.get().records

    expect(new Set(records.map((r) => r.phase))).toEqual(
      new Set(["submitting", "l2_mined", "awaiting_proven", "finalizing_l1", "done", "failed"]),
    )
    const finalizing = records.filter((r) => r.phase === "finalizing_l1")
    expect(finalizing.filter((r) => r.finalizeTxHash)).toHaveLength(1)
    expect(finalizing.filter((r) => !r.finalizeTxHash)).toHaveLength(2)
    expect(records.filter((r) => r.phase === "failed" && r.failure)).toHaveLength(1)
    expect(records.filter((r) => r.phase === "submitting")).toHaveLength(2)
    expect(records.some((r) => r.endTime)).toBe(true)
    expect(records.some((r) => r.l2TxHash)).toBe(true)
    expect(records.some((r) => r.l1TxHash)).toBe(true)
    expect(records.some((r) => r.cancelReason || r.walletProvider)).toBe(false)
  })

  it("completes every post-mine withdrawal with what the mined event and the tracker write", async () => {
    await seed("activity")
    const { getAddress, parseUnits } = await import("viem")
    const { WITHDRAW_RELAYER_TIP } = await import("@obsidion/core/constants")
    const records = (await withdrawalStore()).list.get().records

    for (const record of records) {
      expect(record.rawAmount).toBe(parseUnits(record.amount, 18).toString())
      expect(record.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
    }
    const postMine = records.filter((r) => r.phase !== "submitting" && r.phase !== "failed")
    expect(postMine.length).toBeGreaterThan(0)
    for (const record of postMine) {
      expect(record.l2TxHash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(typeof record.blockNumber).toBe("number")
      if (record.phase !== "l2_mined") expect(record.withdrawalId).toMatch(/^0x[0-9a-f]{64}$/)
    }
    expect(records.every((r) => r.recipient === getAddress(r.recipient))).toBe(true)
  })

  it("offers each stalled-withdrawal action exactly where it applies", async () => {
    await seed("activity")
    const { canSelfFinalizeWithdrawal, isWithdrawalDelayed } = await import("@obsidion/front-core")
    const records = (await withdrawalStore()).list.get().records

    const now = Date.now()
    expect(records.filter((r) => canSelfFinalizeWithdrawal(r, now)).map((r) => r.localId)).toEqual([
      "wdraw_demo_7",
    ])
    expect(
      new Set(
        records
          .filter((r) => isWithdrawalDelayed(r, now) && !canSelfFinalizeWithdrawal(r, now))
          .map((r) => r.localId),
      ),
    ).toEqual(new Set(["wdraw_demo_3", "wdraw_demo_8"]))
  })

  it("stamps the identity and the records on the page's clock, whatever the system's reads", async () => {
    const pageNow = () => Date.now() - 30 * 86_400_000
    await seed("activity", pageNow)
    const { identity } = seededSession()
    await identity.ready
    expect(identity.get().value?.claimedAt).toBeLessThanOrEqual(pageNow())
    const { WITHDRAWAL_SUBMIT_TIMEOUT_MS } = await import("@obsidion/front-core")
    const store = await withdrawalStore()
    const failed = await store.failInterrupted(pageNow(), WITHDRAWAL_SUBMIT_TIMEOUT_MS)
    expect(failed.map((r) => r.localId)).toEqual(["wdraw_demo_9"])
  })

  it("fails the interrupted submission on hydration and leaves the live one proving", async () => {
    await seed("activity")
    const { WITHDRAWAL_SUBMIT_TIMEOUT_MS } = await import("@obsidion/front-core")
    const store = await withdrawalStore()

    const failed = await store.failInterrupted(Date.now(), WITHDRAWAL_SUBMIT_TIMEOUT_MS)
    expect(failed.map((r) => r.localId)).toEqual(["wdraw_demo_9"])
    expect(failed[0].failure).toEqual({ code: "withdrawal.interrupted" })
    expect((await store.get("wdraw_demo_1"))?.phase).toBe("submitting")
  })
})

describe("fake L1", () => {
  it("answers every method the recovery channel calls", async () => {
    await seed("recovery")
    const provider = injected()
    const { DEMO_L1_ACCOUNT, DEMO_RECEIPT_DELAY_MS } = await import("../../src/dev/fakeL1Rpc")
    const chainId = config.l1ChainId

    expect(await provider.request({ method: "eth_chainId" })).toBe(`0x${chainId.toString(16)}`)
    expect(await provider.request({ method: "eth_accounts" })).toEqual([DEMO_L1_ACCOUNT])
    expect(await provider.request({ method: "eth_requestAccounts" })).toEqual([DEMO_L1_ACCOUNT])
    expect(
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: `0x${chainId.toString(16)}` }],
      }),
    ).toBe(null)
    expect(await provider.request({ method: "wallet_requestPermissions" })).toEqual([
      { parentCapability: "eth_accounts" },
    ])
    const hash = (await provider.request({ method: "eth_sendTransaction" })) as string
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/)
    const receipt = () =>
      provider.request({ method: "eth_getTransactionReceipt", params: [hash] }) as Promise<{
        status: string
        transactionHash: string
      } | null>
    expect(await receipt()).toBe(null)
    travel(DEMO_RECEIPT_DELAY_MS)
    expect(await receipt()).toMatchObject({ status: "0x1", transactionHash: hash })
    expect(await provider.request({ method: "eth_blockNumber" })).toMatch(/^0x[0-9a-f]+$/)
  })

  it("holds a submitted transaction pending until viem polls it up", async () => {
    await seed("recovery")
    const { createPublicClient, custom } = await import("viem")
    const { DEMO_RECEIPT_DELAY_MS } = await import("../../src/dev/fakeL1Rpc")
    const client = createPublicClient({ transport: custom(window.ethereum!) })

    const hash = (await injected().request({ method: "eth_sendTransaction" })) as Hex
    const started = Date.now()
    const receipt = await client.waitForTransactionReceipt({ hash })
    expect(receipt.status).toBe("success")
    expect(Date.now() - started).toBeGreaterThanOrEqual(DEMO_RECEIPT_DELAY_MS)
  })

  it("answers the deposit token's ERC-20 metadata", async () => {
    await seed("recovery")
    const { createPublicClient, custom, erc20Abi } = await import("viem")
    const { DEMO_L1_TOKEN } = await import("../../src/dev/demoFixtures")
    const { DEMO_L1_ACCOUNT, DEMO_SIPA_BALANCE } = await import("../../src/dev/fakeL1Rpc")
    const client = createPublicClient({ transport: custom(window.ethereum!) })
    const read = (functionName: "decimals" | "symbol" | "balanceOf") =>
      client.readContract({
        address: DEMO_L1_TOKEN,
        abi: erc20Abi,
        functionName,
        args: functionName === "balanceOf" ? [DEMO_L1_ACCOUNT] : [],
      } as never)

    expect(await read("decimals")).toBe(18)
    expect(await read("symbol")).toBe("DAI")
    expect(await read("balanceOf")).toBe(DEMO_SIPA_BALANCE)
  })

  it("answers each picker token's own ERC-20 metadata and balance", async () => {
    window.history.replaceState({}, "", "/?demo=fresh")
    await seed("fresh")
    const { createPublicClient, custom, erc20Abi } = await import("viem")
    const { loadDepositTokens } = await import("@obsidion/front-core")
    const { DEMO_L1_ACCOUNT, DEMO_L1_TOKENS } = await import("../../src/dev/fakeL1Rpc")
    const client = createPublicClient({ transport: custom(window.ethereum!) })

    const picked = (await loadDepositTokens(seeded)).options.filter((t) => t.swapped)
    expect(picked.map((t) => t.symbol)).toEqual(["USDC", "USDT"])

    for (const option of picked) {
      const address = option.address
      const read = (functionName: "decimals" | "symbol" | "balanceOf") =>
        client.readContract({
          address,
          abi: erc20Abi,
          functionName,
          args: functionName === "balanceOf" ? [DEMO_L1_ACCOUNT] : [],
        } as never)
      const expected = DEMO_L1_TOKENS[address.toLowerCase()]

      expect(await read("decimals")).toBe(option.decimals)
      expect(await read("decimals")).toBe(expected.decimals)
      expect(await read("symbol")).toBe(option.symbol)
      expect(await read("balanceOf")).toBe(expected.balance)
    }
  })

  it("answers every read behind the deposit quote, so the screen's affordances light up", async () => {
    window.history.replaceState({}, "", "/?demo=fresh")
    await seed("fresh")
    const { decodeAbiParameters, encodeFunctionData, parseAbi } = await import("viem")
    const { loadDepositTokens } = await import("@obsidion/front-core")
    const { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP, DEMO_TOKEN_DECIMALS } = await import(
      "../../src/dev/fakeL1Rpc"
    )
    const { DEMO_L1_TOKEN, DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")

    const call = async (to: string, data: string) => {
      const response = await fetch(config.l1RpcUrl, {
        method: "POST",
        body: JSON.stringify({ id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
      })
      return (await response.json()).result as `0x${string}`
    }
    const read = async (to: string, signature: string, type: string, args: unknown[] = []) => {
      const data = encodeFunctionData({ abi: parseAbi([signature]), args } as never)
      return decodeAbiParameters([{ type }], await call(to, data))[0]
    }

    expect(await read(DEMO_L1_TOKEN, "function decimals() view returns (uint8)", "uint8")).toBe(
      DEMO_TOKEN_DECIMALS,
    )
    expect(
      await read(
        DEMO_OXIDE_TUPLE.sipaFactory!,
        "function implementationFor(uint8 intent) view returns (address)",
        "address",
        [1],
      ),
    ).not.toBe(`0x${"00".repeat(20)}`)
    const row = decodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint128" }, { type: "uint128" }],
      await call(
        DEMO_OXIDE_TUPLE.forwardingTable!,
        encodeFunctionData({
          abi: parseAbi([
            "function rowFor(address token, uint8 intent) view returns (address, address, uint128, uint128)",
          ]),
          args: [DEMO_L1_TOKEN, 1],
        }),
      ),
    )
    expect(row[0].toLowerCase()).toBe(DEMO_OXIDE_TUPLE.portal.toLowerCase())
    expect(row[2] + row[3]).toBe(DEMO_DEPOSIT_FEE)
    expect(
      await read(
        DEMO_OXIDE_TUPLE.portal!,
        "function TX_AMOUNT_CAP() view returns (uint256)",
        "uint256",
      ),
    ).toBe(DEMO_TX_AMOUNT_CAP)

    expect((await loadDepositTokens(seeded)).options.map((t) => t.symbol)).toEqual([
      "DAI",
      "USDC",
      "USDT",
    ])
  })

  it("never throws on a method it does not model", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await seed("fresh")
    expect(await injected().request({ method: "eth_unheardOf" })).toBe(null)
    expect(warn).toHaveBeenCalled()
  })

  it("answers the balance read on the app's own L1 endpoint", async () => {
    await seed("recovery")
    const { decodeAbiParameters } = await import("viem")
    const { DEMO_SIPA_BALANCE } = await import("../../src/dev/fakeL1Rpc")

    const post = async (body: unknown) => {
      const response = await fetch(config.l1RpcUrl, {
        method: "POST",
        body: JSON.stringify(body),
      })
      return response.json()
    }
    const single = await post({ id: 1, method: "eth_call", params: [{}, "latest"] })
    expect(single.id).toBe(1)
    expect(decodeAbiParameters([{ type: "uint256" }], single.result)[0]).toBe(DEMO_SIPA_BALANCE)

    const batched = await post([
      { id: 7, method: "eth_call", params: [{}, "latest"] },
      { id: 8, method: "eth_chainId" },
    ])
    expect(batched.map((entry: { id: number }) => entry.id)).toEqual([7, 8])
  })

  it("answers the reads the self-sweep makes before it signs", async () => {
    await seed("recovery")
    const { decodeAbiParameters, encodeFunctionData, parseAbi } = await import("viem")
    const { DEMO_DEPOSIT_FEE, DEMO_L1_TOKEN, DEMO_SIPA_BALANCE } = await import(
      "../../src/dev/fakeL1Rpc"
    )
    const stuck = (await depositRecords()).find(
      (r) =>
        r.phase === "sweeping" &&
        !r.sweepTxHash &&
        r.amountAtomic === (18n * 10n ** 18n).toString(),
    )!

    const call = async (data: string) => {
      const response = await fetch(config.l1RpcUrl, {
        method: "POST",
        body: JSON.stringify({ id: 1, method: "eth_call", params: [{ data }, "latest"] }),
      })
      return (await response.json()).result as `0x${string}`
    }
    const uint = (hex: `0x${string}`) => decodeAbiParameters([{ type: "uint256" }], hex)[0]

    const rowAbi = parseAbi([
      "function rowFor(address token, uint8 intent) view returns (address, address, uint128, uint128)",
    ])
    const balanceAbi = parseAbi(["function balanceOf(address owner) view returns (uint256)"])
    const predictAbi = parseAbi([
      "function predictSIPA(address implementation, bytes32 intentHash, address recoveryAddress, uint256 rollupVersion, bool resweepable) view returns (address)",
    ])

    const [, , beneficiaryFee, sweepTip] = decodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint128" }, { type: "uint128" }],
      await call(encodeFunctionData({ abi: rowAbi, args: [DEMO_L1_TOKEN, 1] })),
    )
    const fee = beneficiaryFee + sweepTip
    const balance = uint(
      await call(encodeFunctionData({ abi: balanceAbi, args: [stuck.sipaAddress] })),
    )
    expect(fee).toBe(DEMO_DEPOSIT_FEE)
    expect(balance).toBe(DEMO_SIPA_BALANCE)
    expect(balance > fee).toBe(true)
    expect(BigInt(stuck.fee!)).toBe(fee)

    const predicted = await call(
      encodeFunctionData({
        abi: predictAbi,
        args: [
          "0xde9050000000000000000000000000000000117e",
          stuck.recipientHash as `0x${string}`,
          stuck.recoveryAddress as `0x${string}`,
          1n,
          true,
        ],
      }),
    )
    expect(decodeAbiParameters([{ type: "address" }], predicted)[0].toLowerCase()).toBe(
      stuck.sipaAddress,
    )

    const code = await fetch(config.l1RpcUrl, {
      method: "POST",
      body: JSON.stringify({ id: 2, method: "eth_getCode", params: [stuck.sipaAddress, "latest"] }),
    })
    expect((await code.json()).result).toBe("0x")
  })
})

describe("withdrawal self-finalize", () => {
  const BURN_TX = `0x${"c7".repeat(32)}` as Hex

  const wiring = async () => {
    const { resolveWithdrawalWiring } = await import("@obsidion/front-core")
    return resolveWithdrawalWiring(await seeded.chain.oxideTuple.read())
  }

  it("resolves the withdrawal rails from the fixture manifest", async () => {
    await seed("activity")
    const { DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")
    expect(await wiring()).toMatchObject({
      portal: DEMO_OXIDE_TUPLE.portal,
      l2Token: DEMO_OXIDE_TUPLE.l2Token,
      plainWithdrawalExecutor: DEMO_OXIDE_TUPLE.plainWithdrawalExecutor,
    })
  })

  it("answers the pre-flight already-released read with false", async () => {
    await seed("activity")
    const { createPublicClient, custom } = await import("viem")
    const { isWithdrawalSpent } = await import("@obsidion/sdk")
    const { DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")
    const client = createPublicClient({ transport: custom(window.ethereum!) })
    expect(
      await isWithdrawalSpent(client, DEMO_OXIDE_TUPLE.portal as Hex, `0x${"c8".repeat(32)}`),
    ).toBe(false)
  })

  it("builds a submittable call with no node and no enclave", async () => {
    await seed("activity")
    const { demoFinalizationBuilder } = await import("../../src/dev/demoFinalization")
    const { DEMO_L1_FUNDER, DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")
    const portal = DEMO_OXIDE_TUPLE.portal as `0x${string}`
    const call = await demoFinalizationBuilder(portal)(BURN_TX, DEMO_L1_FUNDER)

    expect(call.to).toBe(portal)
    expect(call.withdrawalId).toMatch(/^0x[0-9a-f]{64}$/)
    const hash = await injected().request({
      method: "eth_sendTransaction",
      params: [{ to: call.to, data: call.data }],
    })
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("drives the delayed record to a finalization hash without advancing its phase", async () => {
    await seed("activity")
    const { injectedWalletChannel } = await import("../../src/session/l1ExitChannels")
    const { selfFinalizeWithdrawal } = await import(
      "@obsidion/wallet-features/flows/withdraw/selfFinalize"
    )
    const { demoFinalizationBuilder } = await import("../../src/dev/demoFinalization")
    const { DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")
    const { DEMO_RECEIPT_DELAY_MS } = await import("../../src/dev/fakeL1Rpc")
    const { createPublicClient, custom } = await import("viem")
    const { testWagmi } = await import("../support/page")

    const store = await withdrawalStore()
    const record = store.list.get().records.find((r) => r.localId === "wdraw_demo_7")!

    const stages: string[] = []
    const base = await injectedWalletChannel(config, {
      pace,
      wagmi: testWagmi,
      onStage: (s) => stages.push(s),
      readClient: createPublicClient({ transport: custom(window.ethereum!) }),
    })
    const channel = {
      ...base,
      sendTransaction: async (to: `0x${string}`, data: Hex) => {
        const hash = await base.sendTransaction(to, data)
        travel(DEMO_RECEIPT_DELAY_MS)
        return hash
      },
    }

    const hash = await selfFinalizeWithdrawal(record, {
      channel,
      build: demoFinalizationBuilder(DEMO_OXIDE_TUPLE.portal as `0x${string}`),
      portal: (await wiring())!.portal,
      l1: createPublicClient({ transport: custom(window.ethereum!) }),
      store,
    })

    expect(stages).toEqual(["signing", "confirming"])
    const patched = (await store.get("wdraw_demo_7"))!
    expect(patched.finalizeTxHash).toBe(hash)
    expect(patched.phase).toBe("finalizing_l1")
    const { canSelfFinalizeWithdrawal } = await import("@obsidion/front-core")
    expect(canSelfFinalizeWithdrawal(patched, Date.now())).toBe(false)
  })
})

describe("deposit mock", () => {
  it("seeds over the demo deployment, whose bridge an Across feature binds", async () => {
    window.history.replaceState({}, "", "/dev/mock/deposit/address")
    expect(await seed("fresh")).toBe(true)
  })
})

describe("mock switch", () => {
  it("seeds the next mock over a new page and session, and the last page's journey stops", async () => {
    const { stopSession } = await import("../../src/session/currentSession")
    const { opfsBackend } = await import("../../src/platform/storage/walletStorage")
    const journeyed = async () =>
      (await opfsBackend.range("")).filter(([, value]) => value.includes("wdraw_mock"))
    window.history.replaceState({}, "", "/dev/mock/withdraw/withdraw-journey")
    await seed("fresh")
    const first = seeded
    first.leaving.set("leaving")
    stopSession(first.current)
    window.history.replaceState({}, "", "/dev/mock/withdraw/landing")
    await seed("fresh")
    expect(seeded).not.toBe(first)
    expect(seeded.current.open.get()?.page).toBe(seeded)
    first.pace.wake()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await journeyed()).toEqual([])
  })
})

describe("demo profile", () => {
  it("boots with no profile pair in the environment", async () => {
    await bootConfig()
    expect(config.l1RpcUrl).toBe("http://demo.invalid/l1")
  })

  it("boots on sandbox whatever network the shell names", async () => {
    const { resolveBootConfig } = await import("../../src/config/env")
    const { demoBootInput } = await import("../../src/dev/demoProfile")
    const { config } = await resolveBootConfig(demoBootInput({ VITE_NETWORK: "testnet" }))
    expect(config.network).toBe("sandbox")
  })

  it("boots from the fixture even when the shell holds a profile pair", async () => {
    const { resolveBootConfig } = await import("../../src/config/env")
    const { demoBootInput, DEMO_PROFILE_ID } = await import("../../src/dev/demoProfile")
    const { config } = await resolveBootConfig(
      demoBootInput({
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
      }),
    )
    expect(config.network).toBe("sandbox")
    expect(config.oxideProfile?.manifestUrl).toBe("http://demo.invalid/oxide/sandbox.json")
    expect(DEMO_PROFILE_ID).toBe("demo")
  })

  it("leaves the capture harness's own profile alone under its vite mode", async () => {
    const { demoBootInput } = await import("../../src/dev/demoProfile")
    const env = {
      MODE: "ui-capture",
      VITE_CONFIG_PROFILE_URL: "http://127.0.0.1:5499/__ui-capture/profiles/ui-capture.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: "ui-capture",
    }
    expect(demoBootInput(env)).toMatchObject({ env, demoStorage: true })
  })
})
