/**
 * The Earn gateway: no service without the flag, the mock behind it with the URL's profile, and
 * the port calls run as operations whose failures reach the error modal. `@obsidion/front-core` is
 * mocked whole (its built barrel re-exports the mock adapter), so the factory is stood in for by a
 * service that reports the profile it was built with and fails a stake on the `fail` script, the
 * contract the real mock keeps; one case runs the real factory through `vi.importActual` to hold
 * the stand-in to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { EarnMockProfile, EarnMove, EarnService, EarnStage } from "@obsidion/front-core"

const FAIL_MESSAGE = "This move was interrupted before it finished. The amount is still in Home."
const E18 = 10n ** 18n
/** DAI per share on the fake snapshot: 500 shares are $525. */
const SHARE_PRICE = 105n * 10n ** 16n

const h = vi.hoisted(() => ({
  flags: { earnMockRailEnabled: false, earnEnabled: false },
  storage: { adapter: "webStorage" },
  createMockEarnService: vi.fn(),
  showReportableError: vi.fn(),
}))

vi.mock("../src/config/features", () => h.flags)
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: h.storage }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
vi.mock("../src/features/operations/operations", async () =>
  (await import("./support/fakeOperations")).fakeOperationsModule(),
)
vi.mock("@obsidion/front-core", () => ({
  createMockEarnService: h.createMockEarnService,
  sharesToDai: (sharesAtomic: bigint, sharePriceAtomic: bigint) =>
    (sharesAtomic * sharePriceAtomic) / 10n ** 18n,
  // Read by `operationCopy` at import, through the fake operations module.
  INTERRUPTED_ERRORS: {},
}))

interface FakeOptions {
  profile: EarnMockProfile
  homeBalanceAtomic: () => bigint | null
  connectedL1Address?: () => string | undefined
}
type ActionOptions = { onStage?: (stage: EarnStage) => void; operationId?: string }

/** The slice of the mock adapter the gateway touches, plus `options` for the deps assertions. */
interface FakeEarnService {
  options: FakeOptions
  getProfile(): EarnMockProfile
  getSnapshot(): { position: { sharePriceAtomic: bigint } | null }
  stake: ReturnType<typeof vi.fn<(input: bigint, opts?: ActionOptions) => Promise<EarnMove>>>
  exitToL2: ReturnType<typeof vi.fn<(input: bigint, opts?: ActionOptions) => Promise<EarnMove>>>
}

function fakeMove(kind: EarnMove["kind"], inputAtomic: bigint, operationId?: string): EarnMove {
  return {
    id: `earn_${kind}_1`,
    kind,
    phase: "l2_mined",
    startTime: Date.now(),
    phaseEnteredAt: Date.now(),
    inputAtomic,
    inputSymbol: kind === "stake" ? "DAI" : "zk-sUSDS",
    inputDecimals: 18,
    hashes: { l2Tx: `0x${"ab".repeat(32)}` },
    operationId,
  }
}

function fakeService(options: FakeOptions): FakeEarnService {
  const run = (kind: EarnMove["kind"]) =>
    vi.fn(async (inputAtomic: bigint, opts?: ActionOptions) => {
      opts?.onStage?.("building")
      opts?.onStage?.("proving")
      if (options.profile.scripts.has("fail")) throw new Error(FAIL_MESSAGE)
      opts?.onStage?.("submitting")
      return fakeMove(kind, inputAtomic, opts?.operationId)
    })
  return {
    options,
    getProfile: () => options.profile,
    getSnapshot: () => ({ position: { sharePriceAtomic: SHARE_PRICE } }),
    stake: run("stake"),
    exitToL2: run("exit-l2"),
  }
}

const asService = (fake: FakeEarnService) => fake as unknown as EarnService
const asFake = (service: EarnService | null) => service as unknown as FakeEarnService

/** A fresh module graph on `url`, with the flag set: the gateway memo and the latch start empty. */
async function load(flag: boolean, url = "/") {
  h.flags.earnMockRailEnabled = flag
  h.flags.earnEnabled = flag
  window.history.replaceState({}, "", url)
  vi.resetModules()
  const gateway = await import("../src/features/earn/earnGateway")
  const options = await import("../src/features/earn/earnMockOptions")
  const ops = await import("../src/features/operations/operations")
  return { ...gateway, ...options, ops }
}

const deps = (balance: bigint | null) => ({ homeBalanceAtomic: () => balance })

beforeEach(() => {
  sessionStorage.clear()
  h.createMockEarnService.mockImplementation((_storage: unknown, options: FakeOptions) =>
    fakeService(options),
  )
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  window.history.replaceState({}, "", "/")
})

describe("earnMockOptions", () => {
  it("parses a speed and scripts, warns on an unknown word, and round-trips", async () => {
    const { parseEarnMockProfile, formatEarnMockProfile } = await load(true)
    const profile = parseEarnMockProfile(" Stalled ,fast,bogus,seeded,instant")
    expect(profile.speed).toBe("instant")
    expect([...profile.scripts]).toEqual(["stalled", "seeded"])
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unknown word "bogus"'))
    // Declared order, whatever order the words came in.
    expect(formatEarnMockProfile(profile)).toBe("instant,stalled,seeded")
    expect(parseEarnMockProfile("")).toEqual({ speed: "realistic", scripts: new Set() })
  })

  it("latches the URL's profile to the session and keeps it once the query is gone", async () => {
    const first = await load(true, "/?earnMock=fast,stalled")
    expect(first.readEarnMockProfile()).toEqual({ speed: "fast", scripts: new Set(["stalled"]) })
    expect(sessionStorage.getItem(first.EARN_MOCK_SESSION_KEY)).toBe("fast,stalled")

    const second = await load(true, "/earn")
    expect(second.readEarnMockProfile()).toEqual({ speed: "fast", scripts: new Set(["stalled"]) })
    // Read once per graph, whatever the URL does after.
    window.history.replaceState({}, "", "/?earnMock=instant")
    expect(second.readEarnMockProfile().speed).toBe("fast")
  })

  it("a bare ?earnMock is the default profile, and ?earnMock=off clears the latch", async () => {
    sessionStorage.setItem("webwallet.earnMock", "fast,stalled")
    const bare = await load(true, "/?earnMock")
    expect(bare.readEarnMockProfile()).toEqual({ speed: "realistic", scripts: new Set() })
    expect(sessionStorage.getItem("webwallet.earnMock")).toBe("realistic")

    sessionStorage.setItem("webwallet.earnMock", "fast,stalled")
    const off = await load(true, "/?earnMock=off")
    expect(off.readEarnMockProfile()).toEqual({ speed: "realistic", scripts: new Set() })
    expect(sessionStorage.getItem("webwallet.earnMock")).toBeNull()
  })

  it("writeEarnMockProfile moves the latch and the session key together", async () => {
    const { readEarnMockProfile, writeEarnMockProfile } = await load(true, "/?earnMock=fast")
    const scripts = new Set<"sky-paused">(["sky-paused"])
    writeEarnMockProfile({ speed: "instant", scripts })
    scripts.clear()
    // Its own copy: the panel's set can change after the write.
    expect(readEarnMockProfile()).toEqual({ speed: "instant", scripts: new Set(["sky-paused"]) })
    expect(sessionStorage.getItem("webwallet.earnMock")).toBe("instant,sky-paused")
  })
})

describe("getEarnService", () => {
  it("is null without the flag, and builds nothing", async () => {
    const { getEarnService } = await load(false, "/?earnMock=fast,stalled")
    expect(getEarnService(deps(E18))).toBeNull()
    expect(getEarnService(deps(E18))).toBeNull()
    expect(h.createMockEarnService).not.toHaveBeenCalled()
  })

  it("with the flag: the mock over webStorage with the URL's profile, once", async () => {
    const { getEarnService } = await load(true, "/?earnMock=fast,stalled")
    const service = getEarnService({
      homeBalanceAtomic: () => 1000n * E18,
      connectedL1Address: () => "0xabc",
    })
    expect(service).not.toBeNull()
    expect(asFake(service).getProfile()).toEqual({ speed: "fast", scripts: new Set(["stalled"]) })
    expect(h.createMockEarnService).toHaveBeenCalledOnce()
    expect(h.createMockEarnService.mock.calls[0][0]).toBe(h.storage)

    const { options } = asFake(service)
    expect(options.homeBalanceAtomic()).toBe(1000n * E18)
    expect(options.connectedL1Address?.()).toBe("0xabc")

    // A re-render's fresh closures reach the same service; unknown Home reads as null.
    expect(getEarnService(deps(null))).toBe(service)
    expect(h.createMockEarnService).toHaveBeenCalledOnce()
    expect(options.homeBalanceAtomic()).toBeNull()
    expect(options.connectedL1Address?.()).toBeUndefined()
  })

  it("hands the real mock adapter the URL's profile; its failed stake is reported", async () => {
    // The real factory, over the stand-in's storage: what the gateway builds when front-core is
    // not mocked. Memory-backed, since the mocked `webStorage` above is a token, not an adapter.
    const real = await vi.importActual<typeof import("@obsidion/front-core")>(
      "@obsidion/front-core",
    )
    const memory = new Map<string, string>()
    h.createMockEarnService.mockImplementation((_storage: unknown, options: FakeOptions) =>
      real.createMockEarnService(
        {
          getItem: async (key) => memory.get(key) ?? null,
          setItem: async (key, value) => void memory.set(key, value),
          removeItem: async (key) => void memory.delete(key),
          clear: async () => memory.clear(),
        },
        options,
      ),
    )
    const { getEarnService, runStake } = await load(true, "/?earnMock=instant,fail")
    const service = getEarnService(deps(1000n * E18))
    expect(service).not.toBeNull()
    const mock = service as unknown as { getProfile(): EarnMockProfile }
    expect(mock.getProfile()).toEqual({
      speed: "instant",
      scripts: new Set(["fail"]),
    })
    expect(service!.capabilities.movesFunds).toBe(false)

    await expect(runStake(service!, 100n * E18)).rejects.toThrow(FAIL_MESSAGE)
    expect(h.showReportableError).toHaveBeenCalledWith(expect.any(Error), "earn:stake")
    expect(service!.list().map((m) => [m.kind, m.phase])).toEqual([["stake", "failed"]])
  }, 15_000)
})

describe("runStake and runExitToL2", () => {
  it("runs the stake as an earn-stake operation and settles it with the move's hash", async () => {
    const { runStake, ops } = await load(true, "/?earnMock=instant")
    const service = fakeService({ profile: { speed: "instant", scripts: new Set() }, ...deps(E18) })
    const stages: EarnStage[] = []

    const move = await runStake(asService(service), 1000n * E18, (s) => stages.push(s))

    expect(move.kind).toBe("stake")
    expect(stages).toEqual(["building", "proving", "submitting"])
    const [input, opts] = service.stake.mock.calls[0]
    expect(input).toBe(1000n * E18)
    expect(opts?.operationId).toMatch(/^earn-stake_/)
    expect(move.operationId).toBe(opts?.operationId)
    const record = ops.getOperationStore().get(opts!.operationId!)
    expect(record).toMatchObject({
      flow: "earn-stake",
      summary: "$1,000 to Savings",
      state: "settled",
      txHash: move.hashes.l2Tx,
    })
    expect(ops.getOperationsInProgress()).toEqual([])
    expect(h.showReportableError).not.toHaveBeenCalled()
  })

  it("reports a stake the fail script interrupts, and rejects", async () => {
    const { runStake, ops } = await load(true, "/?earnMock=instant,fail")
    const service = fakeService({
      profile: { speed: "instant", scripts: new Set(["fail"]) },
      ...deps(E18),
    })

    await expect(runStake(asService(service), 1000n * E18)).rejects.toThrow(FAIL_MESSAGE)

    expect(h.showReportableError).toHaveBeenCalledOnce()
    const [error, context] = h.showReportableError.mock.calls[0]
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(FAIL_MESSAGE)
    expect(context).toBe("earn:stake")
    // Released: nothing holds the tab, and the sheet may try again.
    expect(ops.getOperationsInProgress()).toEqual([])
  })

  it("rethrows a cancel from a stage callback without the modal", async () => {
    const { runStake, ops } = await load(true, "/?earnMock=instant")
    const service = fakeService({ profile: { speed: "instant", scripts: new Set() }, ...deps(E18) })
    const cancellation = new Error("Cancelled")

    await expect(
      runStake(asService(service), 1000n * E18, (s) => {
        if (s === "proving") throw cancellation
      }),
    ).rejects.toBe(cancellation)

    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(ops.getOperationsInProgress()).toEqual([])
  })

  it("runs the exit as an earn-exit operation priced at the last read's share price", async () => {
    const { runExitToL2, ops } = await load(true, "/?earnMock=instant")
    const service = fakeService({ profile: { speed: "instant", scripts: new Set() }, ...deps(E18) })

    const move = await runExitToL2(asService(service), 500n * E18)

    expect(move.kind).toBe("exit-l2")
    const [input, opts] = service.exitToL2.mock.calls[0]
    expect(input).toBe(500n * E18)
    expect(opts?.operationId).toMatch(/^earn-exit_/)
    expect(ops.getOperationStore().get(opts!.operationId!)).toMatchObject({
      flow: "earn-exit",
      summary: "$525 to Account",
      state: "settled",
    })
  })

  it("reports a failed exit under its own context", async () => {
    const { runExitToL2 } = await load(true, "/?earnMock=instant,fail")
    const service = fakeService({
      profile: { speed: "instant", scripts: new Set(["fail"]) },
      ...deps(E18),
    })

    await expect(runExitToL2(asService(service), 500n * E18)).rejects.toThrow(FAIL_MESSAGE)
    expect(h.showReportableError).toHaveBeenCalledWith(expect.any(Error), "earn:exit")
  })
})

it("preserves old stuck-sweep demo links through the escrow rename", async () => {
  const { parseEarnMockProfile, formatEarnMockProfile } = await load(true)
  const profile = parseEarnMockProfile("fast,stuck-sweep")
  expect([...profile.scripts]).toEqual(["stuck-escrow"])
  expect(formatEarnMockProfile(profile)).toBe("fast,stuck-escrow")
})
