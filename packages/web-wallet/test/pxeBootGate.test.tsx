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
import type { BootError, BootErrorKind } from "../src/ui/PxeBoot"
import type { EndpointProvenance } from "../src/config/env"

vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({
  network: { name: "testnet" },
  initializePXE: vi.fn<(opts: unknown) => Promise<unknown>>(),
  createPxeStore: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  close: vi.fn(async () => {}),
  readPortal: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  getNodeInfo: vi.fn<() => Promise<unknown>>(),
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
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readPortalChainIdentity: (...args: unknown[]) => h.readPortal(...args),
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
const DESKTOP: EndpointProvenance = { source: "desktop", isDefault: false }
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

const node = { getNodeInfo: () => h.getNodeInfo() } as unknown as AztecNode
const store = { close: h.close }

type BootState = { bootStatus: string; bootError?: BootError; retryBoot: () => void }

let container: HTMLDivElement
let root: Root
let latest: BootState | undefined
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
    return byTestId("boot-error")!
  }

  type Failure =
    | "node-mismatch"
    | "wrong-chain"
    | "l1-unavailable"
    | "unreachable"
    | "pool-busy"
    | "other"
  const KIND: Record<Failure, BootErrorKind> = {
    "node-mismatch": "mismatch",
    "wrong-chain": "mismatch",
    "l1-unavailable": "l1-unavailable",
    "unreachable": "unreachable",
    "pool-busy": "pool-busy",
    "other": "other",
  }
  const NAMES: Record<Failure, string> = {
    "node-mismatch": NODE_URL,
    "wrong-chain": RPC_HOST,
    "l1-unavailable": RPC_HOST,
    "unreachable": NODE_URL,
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
      case "pool-busy":
        h.createPxeStore.mockRejectedValue(poolBusy())
        break
      case "other":
        h.initializePXE.mockRejectedValue(new Error("boom"))
        break
    }
  }

  type Source = "default" | "settings" | "desktop"
  function nodeFrom(source: Source) {
    if (source === "default") return
    h.config.endpoints = {
      node: source === "settings" ? SETTINGS : DESKTOP,
      l1Rpc: DEFAULT,
      enclave: DEFAULT,
    }
    h.config.nodeEndpointDigest = DIGEST
    if (source === "desktop")
      vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit" })
  }

  const failures: Failure[] = ["node-mismatch", "wrong-chain", "unreachable", "pool-busy", "other"]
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
        source === "settings" && failure !== "pool-busy",
      )
      // The editor opens whatever is saved; desktop edits endpoints on the launcher's page.
      expect(byTestId("boot-change-endpoints") !== null).toBe(
        source !== "desktop" && failure !== "pool-busy",
      )
      expect(byTestId("boot-desktop-settings") !== null).toBe(source === "desktop")
      expect(byTestId("boot-contact-operator") !== null).toBe(source !== "desktop")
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

  it("under the desktop bridge a wrong-chain RPC links to the launcher settings even with every endpoint default", async () => {
    vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit" })
    await failWith("wrong-chain")
    await mountGate()
    expect(byTestId("boot-desktop-settings")?.getAttribute("href")).toBe("/desktop-settings")
    expect(byTestId("boot-use-default-endpoints")).toBeNull()
    expect(byTestId("boot-change-endpoints")).toBeNull()
    expect(byTestId("boot-contact-operator")).toBeNull()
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
