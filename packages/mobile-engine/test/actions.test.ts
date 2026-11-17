/** The page's action verdicts: front-core's, over what the page knows of an account. */
import {
  memoryStore,
  type ActionVerdict,
  type RailQuery,
  type WalletAction,
} from "@obsidion/front-core"
import { describe, expect, expectTypeOf, it } from "vitest"
import { accountActions } from "../src/app/actions"
import type { RegistrationGates } from "../src/app/registration"
import type { EngineAction, EngineVerdict } from "../src/protocol"

const OPEN = {
  send: "open",
  receive: "open",
  deposit: "open",
  withdraw: "open",
  link: "open",
  requests: "open",
  savings: "open",
  claim: "open",
} as const

type RailState = ReturnType<RailQuery["get"]>
/** The registered rail sponsors the account. */
const RAIL_READY: RailState = { status: "ready", value: false, refreshing: false }

/** An open account named `name`, whose registration's gates are `gates`, and whose rail is ready. */
const held = (
  name: string | undefined,
  gates: RegistrationGates = { claimPending: false, depositOwed: false },
) => ({
  address: `0x${"1f".repeat(32)}`,
  name: memoryStore(name).readonly,
  registration: { gates: memoryStore(gates).readonly } as never,
  railPending: memoryStore(RAIL_READY).readonly,
})

describe("the account's actions", () => {
  it("names front-core's actions and verdicts, which the app cannot import", () => {
    expectTypeOf<EngineAction>().toEqualTypeOf<WalletAction>()
    expectTypeOf<EngineVerdict>().toEqualTypeOf<ActionVerdict>()
  })

  it("opens every action for a named account with no claim landing", () => {
    expect(accountActions(held("ada")).get()).toEqual(OPEN)
  })

  it("sends the tag's actions home while its claim lands, and keeps an owed deposit open", () => {
    expect(accountActions(held("ada", { claimPending: true, depositOwed: true })).get()).toEqual({
      ...OPEN,
      send: "home",
      receive: "home",
      withdraw: "home",
      link: "home",
      requests: "home",
    })
  })

  it("asks an account with no name for one first", () => {
    expect(accountActions(held(undefined)).get()).toEqual({
      ...OPEN,
      send: "name",
      deposit: "name",
      withdraw: "name",
      link: "name",
    })
  })

  it("checks the rail first, then holds its actions while the account registers", () => {
    const rail = memoryStore<RailState>({ status: "pending" })
    const actions = accountActions({ ...held("ada"), railPending: rail.readonly })
    expect(actions.get()).toEqual({
      ...OPEN,
      send: "checking",
      withdraw: "checking",
      link: "checking",
    })
    rail.set({ status: "ready", value: { pending: "message" }, refreshing: false })
    expect(actions.get()).toEqual({
      ...OPEN,
      send: "registering",
      withdraw: "registering",
      link: "registering",
    })
    rail.set(RAIL_READY)
    expect(actions.get()).toEqual(OPEN)
  })

  it("follows the registration as its claim lands", () => {
    const gates = memoryStore<RegistrationGates>({ claimPending: true, depositOwed: false })
    const actions = accountActions({ ...held("ada"), registration: { gates } as never })
    expect(actions.get().send).toBe("home")
    gates.set({ claimPending: false, depositOwed: false })
    expect(actions.get().send).toBe("open")
  })
})
