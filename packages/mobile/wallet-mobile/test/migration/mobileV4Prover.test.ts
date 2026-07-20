import { describe, expect, it, vi } from "vitest"

// Native JSI / sqlite modules can't load under node — stub the import chain.
vi.mock("@obsidion/aztec-sqlite-store", () => ({ createStore: async () => ({}) }))
vi.mock("@aztec/foundation/log", () => ({ createLogger: () => ({}) }))
vi.mock("@obsidion/aztec-react-native-prover", () => ({
  BBRNPrivateKernelProver: class {
    constructor(public simulator: unknown) {}
  },
}))
vi.mock("@obsidion/aztec-react-native-simulator", () => ({ ACVMRNSimulator: class {} }))
vi.mock("@aztec/bb.js", () => ({ setBbGeneration: () => {} }))
vi.mock("@aztec/noir-acvm_js", () => ({
  resolveAcvmNative: () => undefined,
  setAcvmGeneration: () => {},
}))
vi.mock("@aztec/noir-noirc_abi", () => ({ setNoircGeneration: () => {} }))
vi.mock("../../modules/noir-prover", () => ({ setHonkGeneration: () => {} }))

import {
  makeDeviceV4Prover,
  ALREADY_LANDED_EXIT_REF,
  type BootedRuntime,
  type DeviceV4ProverDeps,
} from "@/migration/mobileV4Prover"
import type { GenerationManifestEntry, NetworkType } from "@obsidion/core/types"
import { GENERATIONS } from "@obsidion/core/constants"

const FROZEN: GenerationManifestEntry = {
  version: 3702081260,
  status: "frozen",
  nodeUrl: "http://localhost:8080",
  portalAddress: "0x" + "aa".repeat(20),
  bundleAsset: "exit-v4",
  nativeRuntime: true,
}

const DEPS: DeviceV4ProverDeps = {
  frozen: FROZEN,
  networkName: "sandbox",
  network: "sandbox" as NetworkType,
  isTestAccount: true,
  l1RpcUrl: "http://localhost:8545",
  l1ChainId: 31337,
  authService: { getSecretKey: async () => undefined, getAuthProvider: async () => undefined },
  contractOptions: {},
  toDeviceUrl: (u) => u,
  resolveL1Recipient: async () => "0x" + "bb".repeat(20),
}

const BOOTED: BootedRuntime = {
  runtime: {
    accountAddress: "0x" + "11".repeat(32),
    l2TokenAddress: "0x" + "22".repeat(32),
    getBlockNumber: async () => 42,
    enumerateFrozenNotes: async () => ({ noteCount: 2, totalAmount: "300" }),
    buildProof: async (l1Recipient: string) => ({
      amount: 300n,
      proof: new Uint8Array([1]),
      nullifiers: [{ toString: () => "0x01" }],
      signature: { toString: () => `0xsig:${l1Recipient}` },
    }),
  },
  secretKeyHex: "0x" + "33".repeat(32),
  l1Recipient: "0x" + "bb".repeat(20),
}

// The boot memo is process-wide, keyed by frozen version — each test gets its own.
let nextVersion = 900_000_001
const freshDeps = (): DeviceV4ProverDeps => ({
  ...DEPS,
  frozen: { ...FROZEN, version: nextVersion++ },
})

describe("mobileV4Prover (wired runtime)", () => {
  it("boots the runtime lazily, exactly once across prover calls + request assembly", async () => {
    const boot = vi.fn(async () => BOOTED)
    const { prover, getRequestInputs } = makeDeviceV4Prover(freshDeps(), boot)
    expect(boot).not.toHaveBeenCalled()

    expect(await prover.getBlockNumber()).toBe(42)
    expect((await prover.enumerateFrozenNotes()).totalAmount).toBe("300")
    const inputs = await getRequestInputs()
    expect(boot).toHaveBeenCalledTimes(1)
    expect(inputs.accountAddress).toBe(BOOTED.runtime.accountAddress)
    expect(inputs.l2TokenAddress).toBe(BOOTED.runtime.l2TokenAddress)
    expect(inputs.secretKey).toBe(BOOTED.secretKeyHex)
    expect(inputs.l1Recipient).toBe(BOOTED.l1Recipient)
    expect(inputs.nodeUrl).toBe(FROZEN.nodeUrl)
  })

  it("a failed boot is retryable (no poisoned cache)", async () => {
    const boot = vi
      .fn<() => Promise<BootedRuntime>>()
      .mockRejectedValueOnce(new Error("enclave down"))
      .mockResolvedValue(BOOTED)
    const { prover } = makeDeviceV4Prover(freshDeps(), boot)
    await expect(prover.getBlockNumber()).rejects.toThrow("enclave down")
    expect(await prover.getBlockNumber()).toBe(42)
    expect(boot).toHaveBeenCalledTimes(2)
  })

  it("proves to the request's l1Recipient", async () => {
    const { prover } = makeDeviceV4Prover(freshDeps(), async () => BOOTED)
    const material = await prover.buildProof({ l1Recipient: "0x" + "cc".repeat(20) } as never)
    expect(material.signature.toString()).toContain("0x" + "cc".repeat(20))
  })

  it("the signer fields stay non-key sentinels (passkey + remote TEE)", async () => {
    const { getRequestInputs } = makeDeviceV4Prover(freshDeps(), async () => BOOTED)
    const inputs = await getRequestInputs()
    expect(inputs.teeSecretKey).toBe("0x" + "00".repeat(32))
    expect(inputs.signingKey).toBe("00".repeat(32))
  })

  it("isProvingAvailable mirrors the manifest's nativeRuntime flag", () => {
    const { prover } = makeDeviceV4Prover(freshDeps(), async () => BOOTED)
    expect(prover.isProvingAvailable()).toBe(true)
    const deps = freshDeps()
    const { prover: noFork } = makeDeviceV4Prover(
      { ...deps, frozen: { ...deps.frozen, nativeRuntime: false } },
      async () => BOOTED,
    )
    expect(noFork.isProvingAvailable()).toBe(false)
  })

  const bootedWith = (over: Record<string, unknown>): BootedRuntime => ({
    ...BOOTED,
    runtime: { ...BOOTED.runtime, ...over } as BootedRuntime["runtime"],
  })

  it("submitWithdrawal returns the runtime tx hash", async () => {
    const { prover } = makeDeviceV4Prover(
      freshDeps(),
      async () => bootedWith({ submitWithdrawal: async () => "0x" + "77".repeat(32) }),
    )
    expect(await prover.submitWithdrawal("0x" + "bb".repeat(20))).toBe("0x" + "77".repeat(32))
  })

  // Null submit contract (review finding): a null return means every unit already landed
  // (a benign race between the caller's landed-check and the submit loop), NOT a failure.
  it("maps a null submit to the already-landed sentinel when everything landed", async () => {
    const { prover } = makeDeviceV4Prover(
      freshDeps(),
      async () => bootedWith({ submitWithdrawal: async () => null, withdrawalLanded: async () => true }),
    )
    expect(await prover.submitWithdrawal("0x" + "bb".repeat(20))).toBe(ALREADY_LANDED_EXIT_REF)
  })

  it("throws on a null submit when nothing has landed (genuine missing receipt)", async () => {
    const { prover } = makeDeviceV4Prover(
      freshDeps(),
      async () => bootedWith({ submitWithdrawal: async () => null, withdrawalLanded: async () => false }),
    )
    await expect(prover.submitWithdrawal("0x" + "bb".repeat(20))).rejects.toThrow(/no tx hash/)
  })

  const payload = (unitKey: string, batch: number) => ({
    unitKey,
    batch,
    target: "0x" + "44".repeat(20),
    payoutToken: "0x" + "55".repeat(20),
    calldata: "0xdeadbeef",
    nullifiers: ["0x" + "66".repeat(32)],
    amount: "300",
  })

  it("yields one payload per invocation, not the whole exit at once", async () => {
    const queue = [payload("account", 0), payload("0xa", 0)]
    const nextExitPayload = vi.fn(async () => queue.shift() ?? null)
    const { prover } = makeDeviceV4Prover(freshDeps(), async () => bootedWith({ nextExitPayload }))

    expect((await prover.nextExitPayload())?.unitKey).toBe("account")
    expect((await prover.nextExitPayload())?.unitKey).toBe("0xa")
    // Exhaustion is a null result, not a throw — the caller reads it as "nothing left to send".
    expect(await prover.nextExitPayload()).toBeNull()
    expect(nextExitPayload).toHaveBeenCalledTimes(3)
  })

  it("resolves a fresh recipient for every payload", async () => {
    // resolveSipaAddress is single-use, so reusing the boot-time address would bind an
    // operation to one the resolver has already retired.
    let n = 0
    const deps = { ...freshDeps(), resolveL1Recipient: async () => `0xrecipient${n++}` }
    const nextExitPayload = vi.fn(async () => payload("account", 0))
    const { prover } = makeDeviceV4Prover(deps, async () => bootedWith({ nextExitPayload }))

    await prover.nextExitPayload()
    await prover.nextExitPayload()
    expect(nextExitPayload.mock.calls[0][0].l1Recipient).toBe("0xrecipient0")
    expect(nextExitPayload.mock.calls[1][0].l1Recipient).toBe("0xrecipient1")
  })

  it("forwards the caller's gating and rebuild instructions verbatim", async () => {
    const nextExitPayload = vi.fn(async () => null)
    const { prover } = makeDeviceV4Prover(freshDeps(), async () => bootedWith({ nextExitPayload }))
    const rebuild = { unitKey: "0xa", batch: 1, nullifiers: ["0x" + "77".repeat(32)] }

    await prover.nextExitPayload({ skipUnitKeys: ["account"], rebuild })
    expect(nextExitPayload.mock.calls[0][0]).toMatchObject({ skipUnitKeys: ["account"], rebuild })
  })

  it("defaults to no gating and no rebuild when called bare", async () => {
    const nextExitPayload = vi.fn(async () => null)
    const { prover } = makeDeviceV4Prover(freshDeps(), async () => bootedWith({ nextExitPayload }))

    await prover.nextExitPayload()
    expect(nextExitPayload.mock.calls[0][0]).toMatchObject({ skipUnitKeys: [], rebuild: null })
  })

  // No injected boot — exercises the real bootRuntime, whose exitSubsidyManager guard runs
  // before the auth prompt and any toolchain bind.
  it("refuses to boot without an exitSubsidyManager, naming it", async () => {
    const deps = freshDeps()
    expect(deps.frozen.exitSubsidyManager).toBeUndefined()
    const { prover } = makeDeviceV4Prover(deps)
    await expect(prover.getBlockNumber()).rejects.toThrow(/exitSubsidyManager/)
  })
})

// The exit payload names this manager in unbound calldata, so a wrong value is not rejected by
// the proof — it quotes zero payout and the operation is silently never executed. These pin the
// two addresses that have actually been confused for it.
describe("frozen v4 generation entry (pinned addresses)", () => {
  const V4 = GENERATIONS.find((g) => g.status === "frozen")

  it("binds the exit-flow manager for the v4 portal, not the deposit-flow one", () => {
    expect(V4?.exitSubsidyManager).toBe("0x26D43d09Cef6cD628C92fAA3fC36afeEFd582FfD")
    // Sits beside the right portal in oxide's deploy state — the realistic mix-up.
    expect(V4?.exitSubsidyManager).not.toBe("0x3a9Bf9dDAEE9BAfcb86A68841C0836063E7136Aa")
  })

  it("never names a v5-band manager", () => {
    // The address first supplied for this slot; its PORTAL() is the v5 portal.
    expect(V4?.exitSubsidyManager).not.toBe("0xdF0812f279032D977928824445C72a9C8AFe26Ae")
  })

  it("pins staging's v4 portal, not the same-version decoy", () => {
    expect(V4?.portalAddress).toBe("0x469cA74C8C1dF87bD9d7c706F9470d0bEb99985e")
    // Same ROLLUP_VERSION and underlying, different POOL — a well-formed payload aimed wrong.
    expect(V4?.portalAddress).not.toBe("0x390C2e7B91A5A687aA4FecC2feaC4F1cB59dc120")
  })
})
