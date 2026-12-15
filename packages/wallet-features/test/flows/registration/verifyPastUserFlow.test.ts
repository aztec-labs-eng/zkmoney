// @vitest-environment node
/** The past-user modal's flow over a real page query and a wallet Store, with the list and the check standing in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import {
  fixed,
  memoryStore,
  offerClaimLink,
  queries,
  RECEIVE_TO_ACCOUNT,
  stashPastUserLink,
  type TabStash,
} from "@obsidion/front-core/headless"
import {
  openVerifyPastUserFlow,
  type VerifyDeps,
} from "../../../src/flows/registration/verifyPastUserFlow"
import type { PastUserState } from "../../../src/registration/pastUser"

const OLD = `0x3f${"00".repeat(17)}a91c` as Hex
const OTHER = `0x7a${"00".repeat(17)}0b2d` as Hex
const DEBOUNCE = 350
const OWNER = "0xowner"
const LINK = "c2VjcmV0LWxpbms"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/**
 * A modal over a session whose account is `OWNER`, or none when `signedOut`; the list's answers,
 * the connected wallet and the remembered check are the test's. A check passes, stashing `LINK`
 * as the check does for the account it ran for, or no link when `noLink`. `tag` is the paid tag
 * waiting on activation.
 */
function modal(
  answers: Record<string, boolean | "fail"> = {},
  claim = vi.fn(),
  recalled: PastUserState = { step: "connect" },
  {
    signedOut = false,
    noLink = false,
    tag,
  }: { signedOut?: boolean; noLink?: boolean; tag?: string } = {},
) {
  const account = { getAddress: () => ({ toString: () => OWNER }) }
  const owner = signedOut ? undefined : OWNER
  const tab = new Map<string, string>()
  const tabStash: TabStash = {
    get: (key) => tab.get(key) ?? null,
    set: (key, value) => void tab.set(key, value),
    remove: (key) => void tab.delete(key),
  }
  let kept = recalled
  let open = true
  const pastUser = {
    current: (asked: string | undefined): PastUserState =>
      asked === owner ? kept : { step: "connect" },
    check: vi.fn(async () => {
      if (signedOut && !noLink) stashPastUserLink(tabStash, LINK)
      else if (!noLink) offerClaimLink(tabStash, LINK, true)
      kept = { step: "confirmed", account: OLD }
    }),
    setOpen: vi.fn((next: boolean) => void (open = next)),
    /** Whether the modal is still open. */
    isOpen: () => open,
  }
  const session = {
    account: signedOut ? undefined : fixed("account", account),
    wallet: fixed("wallet", {}),
    linkStatus: () => ({
      read: async () => ({
        link: { status: "unclaimed", baseUnits: 10n, senderTag: "zkmoney" },
        missed: false,
      }),
    }),
    pastUser,
    page: {
      query: queries({
        pace: createPace(),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
      platform: { telemetry: { onboardingEvent: vi.fn() }, storage: { tabStash } },
    },
  } as unknown as VerifyDeps["session"]
  const wallet = memoryStore<Hex | undefined>(undefined)
  const lookups: string[] = []
  const connect = vi.fn(async () => {})
  const navigate = vi.fn()
  const choose = vi.fn()
  const flow = openVerifyPastUserFlow(
    {
      session,
      l1Account: wallet.readonly,
      claim,
      lookup: async (address) => {
        lookups.push(address)
        if (answers[address] === "fail") throw new Error("leaves unreachable")
        return answers[address] === true
      },
    },
    () => ({ connect, navigate, choose, tag }),
  )
  const ended = new AbortController()
  flow.start(ended.signal)
  /** The wallet connects `address`, as the picker would; undefined disconnects it. */
  const connects = (address: Hex | undefined) => wallet.set(address)
  return {
    flow,
    account,
    session,
    pastUser,
    lookups,
    connect,
    connects,
    navigate,
    choose,
    tabStash,
    end: () => ended.abort(),
  }
}

const lookupOf = (flow: ReturnType<typeof modal>["flow"]) => flow.view.get().lookup.kind

describe("the past-user modal", () => {
  it("reads text that can still become an address as idle, and other text as invalid", () => {
    const { flow, lookups } = modal()
    expect(lookupOf(flow)).toBe("idle")
    flow.type("0x3f")
    expect(lookupOf(flow)).toBe("idle")
    flow.type("hello")
    expect(lookupOf(flow)).toBe("invalid")
    expect(lookups).toEqual([])
  })

  it("looks up only the address that held for the debounce", async () => {
    const { flow, lookups } = modal({ [OLD]: true })
    flow.type(OTHER)
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 1)
    flow.type(OLD)
    expect(lookupOf(flow)).toBe("loading")
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(lookups).toEqual([OLD])
    expect(lookupOf(flow)).toBe("found")
  })

  it("reads an address off the list as not found", async () => {
    const { flow } = modal({ [OLD]: false })
    flow.type(OLD)
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(lookupOf(flow)).toBe("not-found")
  })

  it("holds a failed lookup until its retry", async () => {
    const answers: Record<string, boolean | "fail"> = { [OLD]: "fail" }
    const { flow, lookups } = modal(answers)
    flow.type(OLD)
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 4)
    expect(lookupOf(flow)).toBe("error")
    expect(lookups).toHaveLength(1)

    answers[OLD] = true
    flow.retry()
    expect(lookupOf(flow)).toBe("loading")
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(lookupOf(flow)).toBe("found")
  })

  it("fills the connected wallet's address, or asks for one and fills it once it connects", () => {
    const { flow, connect, connects } = modal()
    connects(OLD)
    flow.connectWallet()
    expect(flow.view.get().address).toBe(OLD)
    expect(connect).not.toHaveBeenCalled()

    connects(undefined)
    flow.type("")
    flow.connectWallet()
    expect(connect).toHaveBeenCalledTimes(1)
    connects(OTHER)
    expect(flow.view.get().address).toBe(OTHER)
  })

  it("signs with the typed wallet once it connects, and checks another one first", () => {
    const { flow, account, session, pastUser, connects, connect } = modal()
    flow.type(OLD)
    flow.sign()
    expect(connect).toHaveBeenCalledTimes(1)
    connects(OTHER)
    expect(flow.view.get().address).toBe(OTHER)
    expect(pastUser.check).not.toHaveBeenCalled()

    flow.sign()
    expect(pastUser.check).toHaveBeenCalledWith(OTHER, account, session.linkStatus, undefined)
  })

  it("waits out a chain switch, then signs once the typed wallet connects", () => {
    const { flow, account, session, pastUser, connects } = modal()
    flow.type(OLD)
    connects(OTHER)
    flow.sign()
    // A chain switch leaves the same wallet connected: nothing fills and nothing signs.
    connects(OTHER)
    expect(flow.view.get().address).toBe(OLD)
    expect(pastUser.check).not.toHaveBeenCalled()
    connects(OLD)
    expect(pastUser.check).toHaveBeenCalledWith(OLD, account, session.linkStatus, undefined)
  })

  it("opens on the address of the check the account passed", () => {
    const { flow } = modal({}, vi.fn(), { step: "confirmed", account: OLD })
    expect(flow.view.get().address).toBe(OLD)
  })

  it("looks up again after a start that was aborted and replayed", async () => {
    const { flow, lookups, end } = modal({ [OLD]: true })
    end()
    flow.start(new AbortController().signal)
    flow.type(OLD)
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(lookups).toEqual([OLD])
    expect(lookupOf(flow)).toBe("found")
  })

  it("keeps a failed free claim's error and lets it be tried again", async () => {
    const refused = new WalletError("unknown")
    const claim = vi.fn(() => {
      throw refused
    })
    const { flow } = modal({}, claim)
    await flow.claimTag("alice")
    expect(flow.view.get()).toMatchObject({ claiming: false, error: refused })
    await flow.claimTag("alice")
    expect(claim).toHaveBeenCalledTimes(2)
  })

  it("sends a visitor's pass on to its link's signup, and a pass kept from before on opening", async () => {
    const { flow, pastUser, connects, navigate, choose } = modal({}, vi.fn(), undefined, {
      signedOut: true,
    })
    connects(OLD)
    flow.type(OLD)
    flow.sign()
    await vi.advanceTimersByTimeAsync(0)
    expect(pastUser.isOpen()).toBe(false)
    expect(navigate).toHaveBeenCalledExactlyOnceWith(`/link#${LINK}`, {
      replace: true,
      state: RECEIVE_TO_ACCOUNT,
    })
    expect(choose).not.toHaveBeenCalled()

    navigate.mockClear()
    flow.start(new AbortController().signal)
    expect(navigate).toHaveBeenCalledOnce()
  })

  it.each([
    ["a visitor's pass", { signedOut: true }],
    ["a signed-in pass", {}],
  ])("sends %s with no link left straight to the free name's pick", async (_, opts) => {
    const { flow, pastUser, connects, navigate, choose } = modal({}, vi.fn(), undefined, {
      ...opts,
      noLink: true,
    })
    connects(OLD)
    flow.type(OLD)
    flow.sign()
    await vi.advanceTimersByTimeAsync(0)
    expect(pastUser.isOpen()).toBe(false)
    expect(choose).toHaveBeenCalledOnce()
    expect(navigate).not.toHaveBeenCalled()
  })

  it("keeps a signed-in pass on its link's ticket", async () => {
    const { flow, pastUser, connects, navigate, choose } = modal()
    const off = flow.ticket.subscribe(() => {})
    expect(flow.ticket.get()).toBeUndefined()
    connects(OLD)
    flow.type(OLD)
    flow.sign()
    await vi.advanceTimersByTimeAsync(0)
    expect(flow.ticket.get()).toEqual({ amount: 10n, senderTag: "zkmoney" })
    expect(pastUser.isOpen()).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
    expect(choose).not.toHaveBeenCalled()
    off()
  })

  it("keeps a signed-in pass with a tag to claim on its ticket, with no link left", async () => {
    const { flow, pastUser, connects, choose } = modal({}, vi.fn(), undefined, {
      noLink: true,
      tag: "alice",
    })
    connects(OLD)
    flow.type(OLD)
    flow.sign()
    await vi.advanceTimersByTimeAsync(0)
    expect(flow.ticket.get()).toBeUndefined()
    expect(pastUser.isOpen()).toBe(true)
    expect(choose).not.toHaveBeenCalled()
  })

  it("looks nothing up once the modal closes", async () => {
    const { flow, lookups, end } = modal({ [OLD]: true })
    flow.type(OLD)
    end()
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 4)
    expect(lookups).toEqual([])
  })
})
