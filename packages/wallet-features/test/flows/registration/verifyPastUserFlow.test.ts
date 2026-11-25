// @vitest-environment node
/** The past-user modal's flow over a real page query, with the list, the wallet and the check standing in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import { fixed, memoryStore, queries } from "@obsidion/front-core/headless"
import {
  openVerifyPastUserFlow,
  type VerifyDeps,
} from "../../../src/flows/registration/verifyPastUserFlow"
import type { PastUserState } from "../../../src/registration/pastUser"

const OLD = `0x3f${"00".repeat(17)}a91c` as Hex
const OTHER = `0x7a${"00".repeat(17)}0b2d` as Hex
const DEBOUNCE = 350
const OWNER = "0xowner"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/**
 * A modal over a session whose account is `OWNER`; the list's answers, the connected wallet and
 * `OWNER`'s remembered check are the test's.
 */
function modal(
  answers: Record<string, boolean | "fail"> = {},
  claim = vi.fn(),
  recalled: PastUserState = { step: "connect" },
) {
  const account = { getAddress: () => ({ toString: () => OWNER }) }
  const pastUser = {
    current: (owner: string | undefined): PastUserState =>
      owner === OWNER ? recalled : { step: "connect" },
    check: vi.fn(async () => {}),
    setOpen: vi.fn(),
  }
  const session = {
    account: fixed("account", account),
    wallet: fixed("wallet", {}),
    pastUser,
    page: {
      query: queries({
        pace: createPace(),
        visible: memoryStore(true).readonly,
        now: () => Date.now(),
      }),
      platform: { telemetry: { onboardingEvent: vi.fn() } },
    },
  } as unknown as VerifyDeps["session"]
  let connected: Hex | undefined
  const watchers = new Set<(address: Hex | undefined, before: Hex | undefined) => void>()
  const lookups: string[] = []
  const connect = vi.fn(async () => {})
  const flow = openVerifyPastUserFlow(
    {
      session,
      l1Account: {
        address: () => connected,
        watch(onChange) {
          watchers.add(onChange)
          return () => void watchers.delete(onChange)
        },
      },
      claim,
      lookup: async (address) => {
        lookups.push(address)
        if (answers[address] === "fail") throw new Error("leaves unreachable")
        return answers[address] === true
      },
    },
    () => ({ connect }),
  )
  const ended = new AbortController()
  flow.start(ended.signal)
  /** The wallet reports `address`, as the picker would; undefined disconnects it. */
  const connects = (address: Hex | undefined) => {
    const before = connected
    connected = address
    for (const onChange of watchers) onChange(address, before)
  }
  return { flow, account, pastUser, lookups, connect, connects, end: () => ended.abort() }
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
    const { flow, account, pastUser, connects, connect } = modal()
    flow.type(OLD)
    flow.sign()
    expect(connect).toHaveBeenCalledTimes(1)
    connects(OTHER)
    expect(flow.view.get().address).toBe(OTHER)
    expect(pastUser.check).not.toHaveBeenCalled()

    flow.sign()
    expect(pastUser.check).toHaveBeenCalledWith(OTHER, account)
  })

  it("waits out a chain switch, then signs once the typed wallet connects", () => {
    const { flow, account, pastUser, connects } = modal()
    flow.type(OLD)
    connects(OTHER)
    flow.sign()
    // A chain switch reports the same wallet again: nothing fills and nothing signs.
    connects(OTHER)
    expect(flow.view.get().address).toBe(OLD)
    expect(pastUser.check).not.toHaveBeenCalled()
    connects(OLD)
    expect(pastUser.check).toHaveBeenCalledWith(OLD, account)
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

  it("looks nothing up once the modal closes", async () => {
    const { flow, lookups, end } = modal({ [OLD]: true })
    flow.type(OLD)
    end()
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 4)
    expect(lookups).toEqual([])
  })
})
