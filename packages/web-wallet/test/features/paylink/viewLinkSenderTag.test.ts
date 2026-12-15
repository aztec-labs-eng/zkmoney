// @vitest-environment node
/**
 * A link read shows the creator's tag only when the name registry puts that tag on the funding
 * transfer's sender, shows the note's amount only in a token the active or a historic deployment
 * lists, and a note read that never answers or fails leaves the link unclaimed without its note.
 */
import { testErrors } from "../../support/errors"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { sandboxProfile } from "../../fixtures/sandboxProfile"
import { testAnalytics } from "../../support/analytics"

const CREATOR = "0x" + "0a".repeat(32)
const OTHER = "0x" + "0b".repeat(32)
const MEMO = "lunch"
const TAG = "river"
const CHAIN = sandboxProfile().shared.l1ChainId
const ROLLUP_VERSION = Number(sandboxProfile().shared.rollupVersion)
const ACTIVE = { portal: "0x" + "11".repeat(20), l2Token: "0x" + "07".repeat(32) }
/** A token no deployment lists. */
const LOOK_ALIKE = "0x" + "0d".repeat(32)

const resolved = vi.hoisted(() => ({
  senderTag: undefined as string | undefined,
  hang: false,
  failure: undefined as Error | undefined,
  token: "",
}))
/** Whether the page's token check can't answer. */
const deployments = { unread: false }
const resolveTagViaRegistry = vi.fn()

vi.stubGlobal("location", { origin: "https://wallet.test" })
const config = await (await import("../../support/seedBootConfig")).sandboxConfig()
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({
    paylinkType: "direct",
    chainId: CHAIN,
    rollupVersion: ROLLUP_VERSION,
  }),
  PaylinkService: class {
    isPaylinkClaimed = async () => false
    resolveLink = async () => {
      if (resolved.failure) throw resolved.failure
      return resolved.hang ? new Promise<never>(() => {}) : this.note()
    }
    note = () => ({
      note: { amount: 5n * 10n ** 18n, tokenAddress: { toString: () => resolved.token } },
      commitment: { toString: () => "0x0" },
      memo: MEMO,
      senderTag: resolved.senderTag,
      from: CREATOR,
    })
  },
}))

const { viewLink } = await import("@obsidion/wallet-features/flows/paylink/sponsoredPaylink")
const { readLinkStatus } = await import("@obsidion/wallet-features/flows/paylink/linkStatus")
const { browserHost } = await import("../../../src/app/browserHost")
const { currentSession } = await import("../../../src/session/currentSession")
const { fakeReads } = await import("../../support/fakeReads")
const page = {
  config,
  platform: browserHost(currentSession(), testAnalytics(), testErrors().report),
  chain: fakeReads({
    resolveTag: (tag: string) => resolveTagViaRegistry(tag),
    // The page's token check: the active deployment's token passes, any other is refused.
    paylinkTuple: async (token: string) => {
      if (deployments.unread) throw new Error("l1 down")
      if (token !== ACTIVE.l2Token) throw new WalletError("paylink.deploymentUnavailable")
      return ACTIVE
    },
  }),
  escrowRead: () => ({ read: async () => ({ note: {} }) }),
}
const deps = { session: { page }, wallet: {}, contractService: {} } as never

beforeEach(() => {
  resolved.token = ACTIVE.l2Token
})

describe("viewLink's sender tag", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    resolved.senderTag = TAG
    resolved.hang = false
  })

  it("keeps a tag the registry resolves to the funding transfer's sender", async () => {
    resolveTagViaRegistry.mockResolvedValue({
      status: "resolved",
      l2Address: CREATOR.toUpperCase(),
    })
    const link = await viewLink(deps, "frag")
    expect(link).toMatchObject({ memo: MEMO, senderTag: TAG })
    expect(resolveTagViaRegistry).toHaveBeenCalledWith(TAG)
  })

  it.each([
    ["resolves to another account", async () => ({ status: "resolved", l2Address: OTHER })],
    ["is not registered", async () => ({ status: "notFound" })],
    ["cannot be checked", async () => Promise.reject(new Error("rpc down"))],
  ])("drops a tag that %s", async (_case, resolution) => {
    resolveTagViaRegistry.mockImplementation(resolution)
    const link = await viewLink(deps, "frag")
    expect(link.memo).toBe(MEMO)
    expect(link.senderTag).toBeUndefined()
  })

  it("drops a tag whose check never answers", async () => {
    vi.useFakeTimers()
    resolveTagViaRegistry.mockReturnValue(new Promise<never>(() => {}))
    const link = viewLink(deps, "frag")
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await link).toMatchObject({ memo: MEMO, senderTag: undefined })
  })
})

describe("viewLink's token", () => {
  beforeEach(() => {
    vi.useRealTimers()
    resolved.hang = false
    resolved.failure = undefined
    resolveTagViaRegistry.mockResolvedValue({ status: "notFound" })
  })

  it("shows the amount of a note in a token a deployment lists", async () => {
    expect(await viewLink(deps, "frag")).toMatchObject({
      status: "unclaimed",
      amount: "5",
      tokenAddress: ACTIVE.l2Token,
    })
  })

  it("marks a note in a token no deployment lists unrecognized, with nothing of the note shown", async () => {
    resolved.token = LOOK_ALIKE
    const link = await viewLink(deps, "frag")
    expect(link.status).toBe("unrecognized")
    expect(link.amount).toBeUndefined()
    expect(link.baseUnits).toBeUndefined()
    expect(link.tokenAddress).toBeUndefined()
    expect(link.memo).toBeUndefined()
    expect(link.claimableFrom).toBeUndefined()
  })

  it("logs a token check that cannot answer, and shows the link unclaimed without its note", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    resolved.token = LOOK_ALIKE
    deployments.unread = true
    try {
      expect(await viewLink(deps, "frag")).toMatchObject({ status: "unclaimed", amount: undefined })
      expect(warn).toHaveBeenCalledWith("[paylink.statusUnread]", expect.any(Error))
    } finally {
      deployments.unread = false
      warn.mockRestore()
    }
  })
})

describe("viewLink's note read", () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resolved.hang = true
    resolved.failure = undefined
  })

  it("logs a note read that fails, and shows the link unclaimed without its note", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    resolved.failure = new Error("pxe down")
    expect(await viewLink(deps, "frag")).toMatchObject({ status: "unclaimed", amount: undefined })
    expect(warn).toHaveBeenCalledWith("[paylink.statusUnread]", resolved.failure)
  })

  it("refuses a note on other terms with its code, and logs nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const refusal = new WalletError("paylink.termsMismatch")
    resolved.failure = refusal
    await expect(viewLink(deps, "frag")).rejects.toBe(refusal)
    expect(warn).not.toHaveBeenCalled()
  })

  it("shows the link unclaimed without its note once the note read never answers", async () => {
    vi.useFakeTimers()
    const link = viewLink(deps, "frag")
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await link).toMatchObject({ status: "unclaimed", amount: undefined })
  })

  it("lets go of the note read at once when the read is aborted", async () => {
    const aborted = new AbortController()
    const link = viewLink(deps, "frag", aborted.signal)
    aborted.abort()
    expect(await link).toMatchObject({ status: "unclaimed", amount: undefined })
  })

  it("lets go of a status read's note read at once when that read is aborted", async () => {
    const aborted = new AbortController()
    // This suite has no sessionStorage, so the tab keeps nothing.
    const tabStash = { get: () => null, set: () => {}, remove: () => {} }
    const session = { page: { ...page, platform: { ...page.platform, storage: { tabStash } } } }
    const chain = { wallet: {}, contractService: {} }
    const read = readLinkStatus(session as never, chain as never, "frag", undefined, aborted.signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    aborted.abort()
    expect(await read).toMatchObject({ missed: true, link: { status: "unclaimed" } })
  })
})
