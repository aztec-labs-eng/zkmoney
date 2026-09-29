/**
 * The boot gate: L1 is the identity source, the node must agree, and both are read before the
 * OPFS store opens. The default node alone may boot on its own answers when L1 yields no identity;
 * every refusal renders in AccountGate with the exit the endpoint's provenance allows.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { PortalIdentityCall } from "@obsidion/sdk"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { BootErrorKind } from "../src/ui/PxeBoot"
import type { EndpointProvenance } from "../src/config/env"

vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({
  network: { name: "testnet" },
  initializePXE: vi.fn<(opts: unknown) => Promise<unknown>>(),
  createPxeStore: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  close: vi.fn(async () => {}),
  readPortal: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  getNodeInfo: vi.fn<() => Promise<unknown>>(),
  getChainTips: vi.fn<() => Promise<unknown>>(),
  getL1Constants: vi.fn<() => Promise<unknown>>(),
  verifyAnchor: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  readL1Block: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  readObservation: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  readStatus: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  readArchiveAt: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  fireEvent: vi.fn(),
  showErrorModal: vi.fn(),
  showReportableError: vi.fn(),
  reload: vi.fn(),
  config: {} as Record<string, unknown>,
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ currentNetwork: h.network, initializePXE: h.initializePXE }),
  useContractServiceContext: () => ({ contractService: undefined }),
}))
// The archive proof hashes with bb.js, which jsdom's Uint8Array breaks; its verdict is scripted here and
// the proof is tested in front-core.
vi.mock("../../front-core/dist/core/services/chain/chainAnchor", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  verifyChainAnchor: (...args: unknown[]) => h.verifyAnchor(...args),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readPortalChainIdentity: (...args: unknown[]) => h.readPortal(...args),
  readL1Block: (...args: unknown[]) => h.readL1Block(...args),
  readRollupObservation: (...args: unknown[]) => h.readObservation(...args),
  readRollupStatus: (...args: unknown[]) => h.readStatus(...args),
  readArchiveAt: (...args: unknown[]) => h.readArchiveAt(...args),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => h.config,
}))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => "l1-client" }))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/errors/errorModal", () => ({
  showErrorModal: h.showErrorModal,
  showReportableError: h.showReportableError,
}))
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireEvent: h.fireEvent,
  lapTimer: () => () => 0,
}))
vi.mock("../src/platform/storage/createPxeStore", () => ({ createPxeStore: h.createPxeStore }))

const NODE_URL = "https://node.default.test"
const RPC_HOST = "rpc.default.test"
const RPC_KEY = "provider-key"
/** The default RPC carries its provider key in the path, as the hosted profile's does. */
const RPC_URL = `https://${RPC_HOST}/v2/${RPC_KEY}`
const PORTAL = "0x" + "c".repeat(40)
const L1 = {
  l1ChainId: 11155111,
  rollupVersion: "1821665230",
  rollupAddress: "0x" + "a".repeat(40),
  inboxAddress: "0x" + "b".repeat(40),
}
const DEFAULT: EndpointProvenance = { source: "default", isDefault: true }
const SETTINGS: EndpointProvenance = { source: "settings", isDefault: false }
const DIGEST = "0123456789abcdef0123456789abcdef"

type NodeAnswer = {
  l1ChainId: number
  rollupVersion: number
  rollupAddress: string
  inboxAddress: string
}

/** A `getNodeInfo()` answer, addresses as the EthAddress-like objects the node client returns. */
const nodeAnswer = (over: Partial<NodeAnswer> = {}) => {
  const a = {
    l1ChainId: L1.l1ChainId,
    rollupVersion: Number(L1.rollupVersion),
    // Case differs from L1's lower-cased form on purpose: the compare is case-insensitive.
    rollupAddress: L1.rollupAddress.toUpperCase().replace("0X", "0x"),
    inboxAddress: L1.inboxAddress,
    ...over,
  }
  return {
    l1ChainId: a.l1ChainId,
    rollupVersion: a.rollupVersion,
    l1ContractAddresses: {
      rollupAddress: { toString: () => a.rollupAddress },
      inboxAddress: { toString: () => a.inboxAddress },
    },
  }
}

const baseConfig = () => ({
  nodeUrl: NODE_URL,
  l1RpcUrl: RPC_URL,
  l1ChainId: L1.l1ChainId,
  proverEnabled: false,
  profileRollupVersion: L1.rollupVersion,
  nodeEndpointDigest: undefined as string | undefined,
  oxideProfile: { portal: PORTAL },
  endpoints: { node: DEFAULT, l1Rpc: DEFAULT, enclave: DEFAULT },
})

const customNode = () => {
  h.config.endpoints = { node: SETTINGS, l1Rpc: DEFAULT, enclave: DEFAULT }
  h.config.nodeEndpointDigest = DIGEST
}

const node = {
  getNodeInfo: () => h.getNodeInfo(),
  getChainTips: () => h.getChainTips(),
  getL1Constants: () => h.getL1Constants(),
  getCheckpoint: async () => undefined,
  getBlockData: async () => undefined,
} as unknown as AztecNode

const GENESIS = "0x" + "9".repeat(64)
const L1_BLOCK = { number: 100, hash: "0x" + "1".repeat(64), timestamp: 1_700_000_000 }
/** The node's tips: `Cc` is its checkpointed checkpoint. */
const tipsAt = (Cc: number, Lc = Cc) => {
  const id = (block: number, checkpoint: number) => ({
    block: { number: block, hash: "0x" + String(block).padStart(64, "0") },
    checkpoint: { number: checkpoint, hash: "0x" + String(checkpoint).padStart(64, "0") },
  })
  return {
    proposed: id(Lc, Cc).block,
    checkpointed: id(Lc, Cc),
    proven: id(Lc, Cc),
    finalized: id(0, 0),
  }
}
/** L1's observation for a chain whose pending and proven checkpoints are `pending` and `proven`. */
const observationAt = (pending = 0, proven = pending, over: Record<string, unknown> = {}) => ({
  l1Block: L1_BLOCK,
  provenCheckpoint: proven,
  provenArchive: GENESIS,
  pendingCheckpoint: pending,
  pendingArchive: GENESIS,
  archiveOfCheckpoint: GENESIS,
  prunable: false,
  effectivePendingCheckpoint: pending,
  ...over,
})
type VerifyArgs = { tips: ReturnType<typeof tipsAt>; observation: ReturnType<typeof observationAt> }
/** The archive check's verdict for a node level with L1. */
const verified = async ({ tips, observation }: VerifyArgs) => ({
  kind: "verified",
  anchor: {
    checkpoint: tips.checkpointed.checkpoint.number,
    lastLeaf: tips.checkpointed.block.number,
    hash: tips.checkpointed.block.hash,
    root: observation.archiveOfCheckpoint,
    atPendingTip: tips.checkpointed.checkpoint.number === observation.pendingCheckpoint,
    provenBlock: tips.checkpointed.block.number,
  },
})
const archiveMismatch = {
  kind: "mismatch",
  what: "checkpointed",
  expected: GENESIS,
  got: "0x" + "1".padStart(64, "0"),
}
const chainEvents = () =>
  h.fireEvent.mock.calls
    .filter(([event]) => event === "node_chain_check")
    .map(([, props]) => `${props.check_phase}:${props.check_outcome}`)
const store = { close: h.close }

type BootState = ReturnType<typeof import("../src/ui/PxeBoot").usePxeBoot>

let container: HTMLDivElement
let root: Root
let latest: BootState | undefined
const current = () => latest as BootState | undefined
let consoleError: ReturnType<typeof vi.spyOn>

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))
const untilSettled = async (done: () => boolean) => {
  for (let i = 0; i < 40 && !done(); i++) await flush()
}

const identityErrors = () => import("@obsidion/front-core")
const wrongChain = async () => {
  const { PortalIdentityMismatchError } = await identityErrors()
  return new PortalIdentityMismatchError({ field: "l1RpcChainId", expected: L1.l1ChainId, got: 1 })
}
const l1Unavailable = async (call: PortalIdentityCall, cause: unknown) => {
  const { L1IdentityUnavailableError } = await identityErrors()
  return new L1IdentityUnavailableError({ call, cause })
}
const poolBusy = () => Object.assign(new Error("pool locked"), { name: "SqlitePoolBusyError" })

beforeEach(() => {
  h.initializePXE.mockReset().mockResolvedValue(undefined)
  h.createPxeStore.mockReset().mockResolvedValue(store)
  h.close.mockClear()
  h.readPortal.mockReset().mockResolvedValue(L1)
  h.getNodeInfo.mockReset().mockResolvedValue(nodeAnswer())
  h.getChainTips.mockReset().mockResolvedValue(tipsAt(0))
  h.getL1Constants.mockReset().mockResolvedValue({ ethereumSlotDuration: 12 })
  h.verifyAnchor.mockReset().mockImplementation((args) => verified(args as VerifyArgs))
  h.readL1Block.mockReset().mockResolvedValue(L1_BLOCK)
  h.readObservation.mockReset().mockResolvedValue(observationAt())
  h.readStatus.mockReset().mockResolvedValue(observationAt())
  h.readArchiveAt.mockReset().mockResolvedValue(undefined)
  h.fireEvent.mockClear()
  h.showErrorModal.mockClear()
  h.showReportableError.mockClear()
  h.reload.mockClear()
  h.config = baseConfig()
  latest = undefined
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  consoleError.mockRestore()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function mountBoot(strict = false) {
  const { PxeBootProvider, usePxeBoot } = await import("../src/ui/PxeBoot")
  function Probe() {
    latest = usePxeBoot()
    return null
  }
  const tree = (
    <PxeBootProvider node={node}>
      <Probe />
    </PxeBootProvider>
  )
  await act(async () => {
    root.render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree)
  })
  await untilSettled(() => latest?.bootStatus !== "booting")
}

const bootFailedCode = () =>
  h.fireEvent.mock.calls.find(([event]) => event === "pxe_boot_failed")?.[1]?.code

describe("PxeBootProvider gate", () => {
  beforeEach(() => vi.resetModules())

  it("all agree: the store opens on the L1 identity and the wallet builds with it pinned", async () => {
    await mountBoot()
    expect(latest?.bootStatus).toBe("ready")
    expect(h.readPortal).toHaveBeenCalledWith("l1-client", PORTAL, L1.l1ChainId)
    expect(h.createPxeStore).toHaveBeenCalledWith(L1.rollupAddress, undefined)
    expect(h.initializePXE).toHaveBeenCalledTimes(1)
    expect(h.initializePXE.mock.calls[0]![0]).toMatchObject({
      node,
      store,
      proverEnabled: false,
      chainIdentity: L1,
    })
    expect(h.fireEvent).toHaveBeenCalledWith("pxe_boot_completed", expect.anything())
    expect(h.fireEvent).not.toHaveBeenCalledWith("node_identity_unverified", expect.anything())
    expect(h.fireEvent).not.toHaveBeenCalledWith("profile_rollup_skew", expect.anything())
  })

  it("a custom node's store carries the endpoint digest", async () => {
    customNode()
    await mountBoot()
    expect(latest?.bootStatus).toBe("ready")
    expect(h.createPxeStore).toHaveBeenCalledWith(L1.rollupAddress, DIGEST)
  })

  it("a node that disagrees on a field is refused before any store opens", async () => {
    h.getNodeInfo.mockResolvedValue(nodeAnswer({ rollupVersion: 999 }))
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "mismatch", field: "rollupVersion" })
    expect(latest?.bootError?.title).toContain(NODE_URL)
    expect(latest?.bootError?.message).toContain("999")
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(h.initializePXE).not.toHaveBeenCalled()
    expect(bootFailedCode()).toBe("mismatch")
    // A refusal renders in place; no modal.
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.showErrorModal).not.toHaveBeenCalled()
  })

  it("a wrong-chain L1 RPC refuses even the default node, naming the RPC", async () => {
    h.readPortal.mockRejectedValue(await wrongChain())
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "mismatch", field: "l1RpcChainId" })
    expect(latest?.bootError?.title).toContain(RPC_HOST)
    expect(latest?.bootError?.title).not.toContain(RPC_KEY)
    expect(latest?.bootError?.title).not.toContain(NODE_URL)
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(bootFailedCode()).toBe("mismatch")
  })

  it.each([
    ["a transport failure", () => new TypeError("Failed to fetch")],
    [
      "a revert",
      () =>
        Object.assign(new Error("execution reverted"), { name: "ContractFunctionExecutionError" }),
    ],
  ])(
    "L1 unavailable on %s: the default node boots on its own answers and says so",
    async (_label, makeCause) => {
      const cause = makeCause()
      h.readPortal.mockRejectedValue(await l1Unavailable("ROLLUP", cause))
      // The node's Inbox differs from L1's fixture, so what reaches the wallet is provably theirs.
      // Its version matches the profile's, the one check left when L1 is silent.
      const theirs = { rollupVersion: 7, inboxAddress: "0x" + "d".repeat(40) }
      h.config.profileRollupVersion = "7"
      h.getNodeInfo.mockResolvedValue(nodeAnswer(theirs))
      await mountBoot()
      expect(latest?.bootStatus).toBe("ready")
      expect(h.createPxeStore).toHaveBeenCalledWith(L1.rollupAddress, undefined)
      expect(h.initializePXE.mock.calls[0]![0]).toMatchObject({
        chainIdentity: {
          l1ChainId: L1.l1ChainId,
          rollupVersion: "7",
          rollupAddress: L1.rollupAddress,
          inboxAddress: theirs.inboxAddress,
        },
      })
      expect(h.fireEvent).toHaveBeenCalledWith("node_identity_unverified", { call: "ROLLUP" })
      expect(consoleError).toHaveBeenCalledWith(expect.any(String), cause)
    },
  )

  it("L1 unavailable with a default node on another chain is refused", async () => {
    h.readPortal.mockRejectedValue(await l1Unavailable("ROLLUP", new TypeError("Failed to fetch")))
    h.getNodeInfo.mockResolvedValue(nodeAnswer({ l1ChainId: 1 }))
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "mismatch", field: "l1ChainId" })
    expect(latest?.bootError?.message).toContain(`this network is chain ${L1.l1ChainId}`)
    expect(latest?.bootError?.message).not.toContain("L1 says")
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(h.fireEvent).not.toHaveBeenCalledWith("node_identity_unverified", expect.anything())
    expect(bootFailedCode()).toBe("mismatch")
  })

  it("L1 unavailable with a custom node is refused", async () => {
    customNode()
    h.readPortal.mockRejectedValue(await l1Unavailable("eth_chainId", new TypeError("timeout")))
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError?.kind).toBe("l1-unavailable")
    expect(latest?.bootError?.title).toContain(RPC_HOST)
    expect(latest?.bootError?.title).not.toContain(RPC_KEY)
    expect(latest?.bootError?.message).toContain("eth_chainId")
    expect(latest?.bootError?.message).toContain(NODE_URL)
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(h.fireEvent).not.toHaveBeenCalledWith("node_identity_unverified", expect.anything())
    expect(bootFailedCode()).toBe("l1-unavailable")
  })

  it("a node that does not answer is unreachable, and its transport error reaches the console", async () => {
    const cause = new TypeError("Failed to fetch")
    h.getNodeInfo.mockRejectedValue(cause)
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError?.kind).toBe("unreachable")
    expect(latest?.bootError?.title).toContain(NODE_URL)
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(bootFailedCode()).toBe("unreachable")
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), cause)
  })

  it("a node that accepts the connection but never answers is unreachable once the deadline passes", async () => {
    vi.useFakeTimers()
    try {
      const { verifiedIdentity } = await import("../src/ui/PxeBoot")
      h.getNodeInfo.mockReturnValue(new Promise(() => {}))
      const outcome = verifiedIdentity(h.config as never, node).then(
        () => "resolved",
        (e: Error) => e.name,
      )
      await vi.advanceTimersByTimeAsync(29_000)
      expect(h.createPxeStore).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await outcome).toBe("NodeUnreachableError")
    } finally {
      vi.useRealTimers()
    }
  })

  it("a node that does not answer beside a wrong-chain RPC reports the mismatch", async () => {
    h.getNodeInfo.mockRejectedValue(new TypeError("Failed to fetch"))
    h.readPortal.mockRejectedValue(await wrongChain())
    await mountBoot()
    expect(latest?.bootError).toMatchObject({ kind: "mismatch", field: "l1RpcChainId" })
  })

  it("a node that does not answer beside an unavailable L1 reports the node", async () => {
    h.getNodeInfo.mockRejectedValue(new TypeError("Failed to fetch"))
    h.readPortal.mockRejectedValue(await l1Unavailable("ROLLUP", new TypeError("timeout")))
    await mountBoot()
    expect(latest?.bootError?.kind).toBe("unreachable")
  })

  it("a profile whose rollup version differs from L1's refuses, before any store opens", async () => {
    h.config.profileRollupVersion = "4"
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "profile-skew", field: "rollupVersion" })
    expect(latest?.bootError?.message).toContain("rollup version 4")
    expect(latest?.bootError?.message).toContain("operator")
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(h.fireEvent).toHaveBeenCalledWith("profile_rollup_skew", {
      profile_version: 4,
      l1_version: Number(L1.rollupVersion),
    })
    expect(bootFailedCode()).toBe("profile-skew")
  })

  it("L1 unavailable with a default node on another rollup version than the profile refuses", async () => {
    h.readPortal.mockRejectedValue(await l1Unavailable("ROLLUP", new TypeError("Failed to fetch")))
    h.getNodeInfo.mockResolvedValue(nodeAnswer({ rollupVersion: 9 }))
    await mountBoot()
    expect(latest?.bootError).toMatchObject({ kind: "profile-skew" })
    expect(h.createPxeStore).not.toHaveBeenCalled()
  })

  it("a failed boot retries by reloading, since the node client memoizes its answers", async () => {
    Object.defineProperty(window, "location", { value: { reload: h.reload }, writable: true })
    h.getNodeInfo.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    await act(async () => latest!.retryBoot())
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.getNodeInfo).toHaveBeenCalledTimes(1)
    expect(h.initializePXE).not.toHaveBeenCalled()
  })

  describe("the wallet lock, one per origin whatever the node", () => {
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks")

    /** A Web Locks fake honoring `ifAvailable`; `held` follows the callback's promise. */
    function lockFake(available: boolean) {
      const state = { requests: [] as { name: string; options: unknown }[], held: false }
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: async (
            name: string,
            options: unknown,
            fn: (lock: { name: string } | null) => Promise<void> | void,
          ) => {
            state.requests.push({ name, options })
            if (!available) return fn(null)
            state.held = true
            await fn({ name })
            state.held = false
          },
        },
      })
      return state
    }

    afterEach(() => {
      if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks)
    })

    it("a booted tab holds it: one name for every node, refused rather than queued", async () => {
      const lock = lockFake(true)
      await mountBoot()
      expect(latest?.bootStatus).toBe("ready")
      expect(lock.requests).toEqual([{ name: "wallet-open", options: { ifAvailable: true } }])
      expect(lock.held).toBe(true)
    })

    it("a tab whose lock another tab holds is already open, whatever store it would use", async () => {
      customNode()
      lockFake(false)
      await mountBoot()
      expect(latest?.bootStatus).toBe("error")
      expect(latest?.bootError?.kind).toBe("pool-busy")
      expect(h.createPxeStore).not.toHaveBeenCalled()
      expect(h.showErrorModal).toHaveBeenCalledTimes(1)
      expect(bootFailedCode()).toBe("pool-busy")
    })

    it("a boot that fails after taking the lock lets it go", async () => {
      const lock = lockFake(true)
      h.initializePXE.mockRejectedValue(new Error("boom"))
      await mountBoot()
      expect(latest?.bootStatus).toBe("error")
      await flush()
      expect(lock.held).toBe(false)
    })

    it("without Web Locks nothing gates the boot", async () => {
      Object.defineProperty(navigator, "locks", { configurable: true, value: undefined })
      await mountBoot()
      expect(latest?.bootStatus).toBe("ready")
    })
  })

  it("a wallet build that fails after the store opened closes the store and reports", async () => {
    const boom = new Error("boom")
    h.initializePXE.mockRejectedValue(boom)
    await mountBoot()
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "other", title: "PXE failed to start" })
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.showReportableError).toHaveBeenCalledWith(boom, "pxe:boot", {
      title: "PXE failed to start",
    })
    expect(bootFailedCode()).toBe("other")
  })

  it("a busy OPFS pool is the already-open modal", async () => {
    h.createPxeStore.mockRejectedValue(poolBusy())
    await mountBoot()
    expect(latest?.bootError?.kind).toBe("pool-busy")
    expect(h.showErrorModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: "zk.money is already open", context: "pxe:boot" }),
    )
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(bootFailedCode()).toBe("pool-busy")
  })

  it("boots once under StrictMode's double mount", async () => {
    await mountBoot(true)
    expect(latest?.bootStatus).toBe("ready")
    expect(h.readPortal).toHaveBeenCalledTimes(1)
    expect(h.getNodeInfo).toHaveBeenCalledTimes(1)
    expect(h.createPxeStore).toHaveBeenCalledTimes(1)
    expect(h.initializePXE).toHaveBeenCalledTimes(1)
  })
})

/** The chain check after the identity check: tips against L1's checkpoints, the archive under L1's root. */
describe("PxeBootProvider chain check", () => {
  beforeEach(() => vi.resetModules())

  const pinRefused = async () => {
    const { RollupReadError } = await import("@obsidion/sdk")
    return new RollupReadError({
      call: "status",
      cause: new Error("unknown block"),
      pinRefused: true,
    })
  }

  it("a node level with L1 boots, and the context carries the identity and the monitor", async () => {
    await mountBoot()
    expect(latest?.bootStatus).toBe("ready")
    expect(latest?.identity).toEqual(L1)
    expect(latest?.monitor).toBeDefined()
    expect(latest?.nodeLag).toBeUndefined()
    expect(h.readObservation).toHaveBeenCalledWith("l1-client", L1.rollupAddress, {
      l1Block: L1_BLOCK,
      checkpoint: 0,
      slotSeconds: 12,
    })
    expect(chainEvents()).toEqual([])
  })

  it("a node behind L1 boots with the lag on the context and one behind event", async () => {
    h.readObservation.mockResolvedValue(observationAt(5))
    await mountBoot()
    expect(latest?.bootStatus).toBe("ready")
    expect(latest?.nodeLag).toEqual({ checkpoints: 5 })
    expect(chainEvents()).toEqual(["boot:behind"])
  })

  it("a node ahead of L1 on two readings is refused before any store opens, the second reading after the confirm delay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getChainTips.mockResolvedValue(tipsAt(1))
    const { PxeBootProvider, usePxeBoot } = await import("../src/ui/PxeBoot")
    function Probe() {
      latest = usePxeBoot()
      return null
    }
    await act(async () => {
      root.render(
        <PxeBootProvider node={node}>
          <Probe />
        </PxeBootProvider>,
      )
    })
    await untilSettled(() => h.readObservation.mock.calls.length >= 1)
    await flush()
    expect(h.readObservation).toHaveBeenCalledTimes(1)
    expect(latest?.bootStatus).toBe("booting")
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    await untilSettled(() => latest?.bootStatus !== "booting")
    expect(h.readObservation).toHaveBeenCalledTimes(2)
    expect(latest?.bootStatus).toBe("error")
    expect(latest?.bootError).toMatchObject({ kind: "chain-mismatch", field: "checkpointed" })
    expect(latest?.bootError?.title).toContain(NODE_URL)
    expect(latest?.bootError?.message).toContain("checkpoint 1")
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(bootFailedCode()).toBe("chain-mismatch")
    expect(chainEvents()).toEqual(["boot:ahead", "boot:refused"])
  })

  it("a node ahead on the first reading and level on the second boots", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getChainTips.mockResolvedValueOnce(tipsAt(1))
    const mounted = mountBoot()
    await untilSettled(() => h.readObservation.mock.calls.length >= 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    await mounted
    expect(latest?.bootStatus).toBe("ready")
    expect(chainEvents()).toEqual(["boot:ahead"])
  })

  it("a node off L1's archive on two readings is refused on the archive", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getChainTips.mockResolvedValue(tipsAt(1))
    h.readObservation.mockResolvedValue(observationAt(1))
    h.verifyAnchor.mockResolvedValue(archiveMismatch)
    const mounted = mountBoot()
    await untilSettled(() => h.readObservation.mock.calls.length >= 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    await mounted
    expect(latest?.bootError).toMatchObject({ kind: "chain-mismatch", field: "archive" })
    expect(latest?.bootError?.message).toContain("archive")
    expect(chainEvents()).toEqual(["boot:archive_mismatch", "boot:refused"])
  })

  it("an archive mismatch on the first reading alone does not refuse", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getChainTips.mockResolvedValue(tipsAt(1))
    h.readObservation.mockResolvedValue(observationAt(1))
    h.verifyAnchor.mockResolvedValueOnce(archiveMismatch)
    const mounted = mountBoot()
    await untilSettled(() => h.readObservation.mock.calls.length >= 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    await mounted
    expect(latest?.bootStatus).toBe("ready")
    expect(chainEvents()).toEqual(["boot:archive_mismatch"])
  })

  it.each([
    ["getChainTips", () => h.getChainTips.mockRejectedValue(new TypeError("Failed to fetch"))],
    ["getL1Constants", () => h.getL1Constants.mockRejectedValue(new TypeError("Failed to fetch"))],
    ["archive check", () => h.verifyAnchor.mockRejectedValue(new Error("world state gone"))],
  ])(
    "a node whose %s throws is unreachable for the default and the custom node alike",
    async (_call, script) => {
      for (const custom of [false, true]) {
        vi.resetModules()
        h.config = baseConfig()
        if (custom) customNode()
        h.fireEvent.mockClear()
        h.createPxeStore.mockClear()
        script()
        latest = undefined
        await mountBoot()
        expect(current()?.bootStatus).toBe("error")
        expect(current()?.bootError?.kind).toBe("unreachable")
        expect(h.createPxeStore).not.toHaveBeenCalled()
        expect(chainEvents()).toEqual(["boot:node_unreachable"])
        act(() => root.unmount())
        root = createRoot(container)
      }
    },
  )

  it("a fractional slot duration is a node failure even for the default node, and no observation is requested", async () => {
    h.getL1Constants.mockResolvedValue({ ethereumSlotDuration: 1.5 })
    await mountBoot()
    expect(latest?.bootError?.kind).toBe("unreachable")
    expect(h.readObservation).not.toHaveBeenCalled()
    expect(chainEvents()).toEqual(["boot:node_unreachable"])
  })

  it("an unverified identity (L1 silent, default node) skips the chain check entirely", async () => {
    h.readPortal.mockRejectedValue(await l1Unavailable("ROLLUP", new TypeError("Failed to fetch")))
    await mountBoot()
    expect(latest?.bootStatus).toBe("ready")
    expect(latest?.monitor).toBeUndefined()
    expect(h.getChainTips).not.toHaveBeenCalled()
    expect(h.readObservation).not.toHaveBeenCalled()
  })

  it("an observation that fails after its retries lets the default node boot and refuses a custom node", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const refused = await pinRefused()
    h.readObservation.mockRejectedValue(refused)
    let mounted = mountBoot()
    for (let i = 0; i < 2; i++) {
      await untilSettled(() => h.readObservation.mock.calls.length >= i + 1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
    }
    await mounted
    expect(h.readObservation).toHaveBeenCalledTimes(3)
    expect(latest?.bootStatus).toBe("ready")
    expect(latest?.monitor).toBeDefined()
    expect(chainEvents()).toEqual(["boot:l1_unavailable"])

    act(() => root.unmount())
    root = createRoot(container)
    vi.resetModules()
    h.config = baseConfig()
    customNode()
    h.fireEvent.mockClear()
    h.readObservation.mockClear()
    latest = undefined
    mounted = mountBoot()
    for (let i = 0; i < 2; i++) {
      await untilSettled(() => h.readObservation.mock.calls.length >= i + 1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
    }
    await mounted
    expect(current()?.bootStatus).toBe("error")
    expect(current()?.bootError?.kind).toBe("l1-unavailable")
    expect(current()?.bootError?.message).toContain("status")
    expect(current()?.bootError?.message).toContain(NODE_URL)
    expect(bootFailedCode()).toBe("l1-unavailable")
  })

  it("an L1 read that stalls past the node's deadline still lets the default node boot unchecked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.readObservation.mockImplementation(
      () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new TypeError("Failed to fetch")), 61_000),
        ),
    )
    const mounted = mountBoot()
    await untilSettled(() => h.readObservation.mock.calls.length >= 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    await mounted
    await untilSettled(() => latest?.bootStatus !== "booting")
    expect(latest?.bootStatus).toBe("ready")
    expect(chainEvents()).toEqual(["boot:l1_unavailable"])
  })

  it("a node whose chain tips never answer is unreachable once the node read's deadline passes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.getChainTips.mockReturnValue(new Promise(() => {}))
    const mounted = mountBoot()
    await untilSettled(() => h.getChainTips.mock.calls.length >= 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await mounted
    await untilSettled(() => latest?.bootStatus !== "booting")
    expect(latest?.bootError?.kind).toBe("unreachable")
    expect(h.createPxeStore).not.toHaveBeenCalled()
    expect(chainEvents()).toEqual(["boot:node_unreachable"])
  })
})

/** Every case here fails the boot, which clears the shared promise, so one module serves them all. */
describe("AccountGate boot error", () => {
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const buttons = () => [...container.querySelectorAll("button")]
  const retryButton = () => buttons().find((b) => b.textContent === "Retry")

  beforeAll(() => {
    vi.resetModules()
    Object.defineProperty(window, "location", { value: { reload: h.reload }, writable: true })
  })

  // The liquid-glass secondary button measures itself.
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
  })

  async function mountGate() {
    const { PxeBootProvider, usePxeBoot } = await import("../src/ui/PxeBoot")
    const { AccountGate } = await import("../src/App")
    function Probe() {
      latest = usePxeBoot()
      return null
    }
    await act(async () => {
      root.render(
        <PxeBootProvider node={node}>
          <Probe />
          <AccountGate />
        </PxeBootProvider>,
      )
    })
    await untilSettled(() => byTestId("boot-error") !== null)
    if (byTestId("boot-error") === null) {
      // The chain refusal waits out the confirm delay on fake timers.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      await untilSettled(() => byTestId("boot-error") !== null)
    }
    return byTestId("boot-error")!
  }

  type Failure =
    | "node-mismatch"
    | "wrong-chain"
    | "l1-unavailable"
    | "unreachable"
    | "chain-mismatch"
    | "pool-busy"
    | "other"
  const KIND: Record<Failure, BootErrorKind> = {
    "node-mismatch": "mismatch",
    "wrong-chain": "mismatch",
    "l1-unavailable": "l1-unavailable",
    "unreachable": "unreachable",
    "chain-mismatch": "chain-mismatch",
    "pool-busy": "pool-busy",
    "other": "other",
  }
  const NAMES: Record<Failure, string> = {
    "node-mismatch": NODE_URL,
    "wrong-chain": RPC_HOST,
    "l1-unavailable": RPC_HOST,
    "unreachable": NODE_URL,
    "chain-mismatch": NODE_URL,
    "pool-busy": "already open",
    "other": "PXE failed to start",
  }

  async function failWith(failure: Failure) {
    switch (failure) {
      case "node-mismatch":
        h.getNodeInfo.mockResolvedValue(nodeAnswer({ l1ChainId: 1 }))
        break
      case "wrong-chain":
        h.readPortal.mockRejectedValue(await wrongChain())
        break
      case "l1-unavailable":
        h.readPortal.mockRejectedValue(await l1Unavailable("INBOX", new TypeError("timeout")))
        break
      case "unreachable":
        h.getNodeInfo.mockRejectedValue(new TypeError("Failed to fetch"))
        break
      case "chain-mismatch":
        vi.useFakeTimers({ shouldAdvanceTime: true })
        h.getChainTips.mockResolvedValue(tipsAt(1))
        break
      case "pool-busy":
        h.createPxeStore.mockRejectedValue(poolBusy())
        break
      case "other":
        h.initializePXE.mockRejectedValue(new Error("boom"))
        break
    }
  }

  // "desktop" is a Settings-saved node under the desktop launcher.
  type Source = "default" | "settings" | "desktop"
  function nodeFrom(source: Source) {
    if (source === "default") return
    h.config.endpoints = { node: SETTINGS, l1Rpc: DEFAULT, enclave: DEFAULT }
    h.config.nodeEndpointDigest = DIGEST
    if (source === "desktop")
      vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
  }

  const failures: Failure[] = [
    "node-mismatch",
    "wrong-chain",
    "unreachable",
    "chain-mismatch",
    "pool-busy",
    "other",
  ]
  const matrix: [Source, Failure][] = [
    ...(["default", "settings", "desktop"] as Source[]).flatMap((s) =>
      failures.map((f) => [s, f] as [Source, Failure]),
    ),
    // L1 unavailable refuses only a custom node.
    ["settings", "l1-unavailable"],
    ["desktop", "l1-unavailable"],
  ]

  it.each(matrix)(
    "a %s node failing with %s renders the error and its exits",
    async (source, failure) => {
      nodeFrom(source)
      await failWith(failure)
      const panel = await mountGate()
      expect(panel.dataset.kind).toBe(KIND[failure])
      expect(panel.textContent).toContain(NAMES[failure])
      expect(panel.textContent).toContain(latest!.bootError!.title)
      expect(panel.textContent).toContain(latest!.bootError!.message)
      expect(retryButton()).toBeDefined()
      // Another tab holding the store is not the endpoints' fault, so that failure clears nothing.
      expect(byTestId("boot-use-default-endpoints") !== null).toBe(
        source !== "default" && failure !== "pool-busy",
      )
      // The editor opens whatever is saved, on every platform.
      expect(byTestId("boot-change-endpoints") !== null).toBe(failure !== "pool-busy")
      expect(byTestId("boot-contact-operator")).not.toBeNull()
      // Retry and the reportable modal keep their roles.
      expect(h.showReportableError).toHaveBeenCalledTimes(failure === "other" ? 1 : 0)
      expect(h.showErrorModal).toHaveBeenCalledTimes(failure === "pool-busy" ? 1 : 0)
    },
  )

  it("Retry reloads the page", async () => {
    await failWith("unreachable")
    await mountGate()
    await act(async () => retryButton()!.click())
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.getNodeInfo).toHaveBeenCalledTimes(1)
  })

  it("under the desktop bridge a dead default node opens the endpoint editor from the error", async () => {
    vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit" })
    await failWith("unreachable")
    await mountGate()
    expect(container.querySelector('a[href="/desktop-settings"]')).toBeNull()
    await act(async () => byTestId("boot-change-endpoints")!.click())
    expect(container.querySelector('dialog[aria-label="Endpoints"]')).not.toBeNull()
  })

  it("a dead default node with nothing saved opens the endpoint editor from the error", async () => {
    await failWith("unreachable")
    await mountGate()
    expect(byTestId("boot-use-default-endpoints")).toBeNull()
    expect(container.querySelector('dialog[aria-label="Endpoints"]')).toBeNull()
    await act(async () => byTestId("boot-change-endpoints")!.click())
    expect(container.querySelector('dialog[aria-label="Endpoints"]')).not.toBeNull()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("a Settings-set L1 RPC beside the default node offers the default endpoints on a wrong chain", async () => {
    h.config.endpoints = { node: DEFAULT, l1Rpc: SETTINGS, enclave: DEFAULT }
    await failWith("wrong-chain")
    await mountGate()
    expect(byTestId("boot-use-default-endpoints")).not.toBeNull()
  })

  it("a profile mismatch under a Settings-set RPC points back to the defaults", async () => {
    h.config.endpoints = { node: DEFAULT, l1Rpc: SETTINGS, enclave: DEFAULT }
    h.config.profileRollupVersion = "4"
    const panel = await mountGate()
    expect(panel.dataset.kind).toBe("profile-skew")
    expect(panel.textContent).toContain("custom node or Ethereum RPC")
    expect(panel.textContent).not.toContain("operator needs")
    expect(byTestId("boot-use-default-endpoints")).not.toBeNull()
  })

  it("a profile mismatch with only a custom enclave still points at the operator", async () => {
    h.config.endpoints = { node: DEFAULT, l1Rpc: DEFAULT, enclave: SETTINGS }
    h.config.profileRollupVersion = "4"
    const panel = await mountGate()
    expect(panel.textContent).toContain("operator needs")
    expect(panel.textContent).not.toContain("custom node or Ethereum RPC")
    expect(byTestId("boot-use-default-endpoints")).toBeNull()
    expect(byTestId("boot-change-endpoints")).not.toBeNull()
  })

  it("Use default endpoints clears the saved overrides, then reloads", async () => {
    localStorage.setItem(
      "webwallet.endpoints",
      JSON.stringify({ node: "https://n.example", l1Rpc: "https://l1.example" }),
    )
    nodeFrom("settings")
    await failWith("node-mismatch")
    await mountGate()
    await act(async () => byTestId("boot-use-default-endpoints")!.click())
    await flush()
    expect(localStorage.getItem("webwallet.endpoints")).toBeNull()
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(byTestId("boot-clear-error")).toBeNull()
  })

  it("a clear the storage refuses shows an inline error and does not reload", async () => {
    nodeFrom("settings")
    await failWith("node-mismatch")
    await mountGate()
    const removeItem = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("denied")
    })
    try {
      await act(async () => byTestId("boot-use-default-endpoints")!.click())
      await flush()
    } finally {
      removeItem.mockRestore()
    }
    expect(byTestId("boot-clear-error")?.textContent).toContain("could not be cleared")
    expect(h.reload).not.toHaveBeenCalled()
    expect(byTestId("boot-error")).not.toBeNull()
  })
})
