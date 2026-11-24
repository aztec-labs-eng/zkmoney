/**
 * The builder joins a front's part of a session to the account's shared scan and link sweep and to
 * the shared fee refuel: a visitor's session has no sweep to read, an account's reads the one its
 * front built, the session owes refuels to the Task its front lists, and a part the front builds on
 * its first read stays unbuilt until then.
 */
import { expect, it } from "vitest"
import { fixed, memoryStore, task, type SessionCore } from "@obsidion/front-core/headless"
import type { FeeWork } from "../../src/engine/fees/fpcRefuel"
import {
  sessionTasks,
  type AccountReads,
  type AccountScan,
  type FrontWork,
} from "../../src/engine/sessionTasks"

const unread = () => {
  throw new Error("read only once a Task runs")
}
const core = {
  deps: {
    wallet: fixed("wallet", {}),
    contractService: fixed("contractService", {}),
    visible: memoryStore(true).readonly,
    page: { now: () => 0, config: { network: "local" } },
  },
  wake: async () => {},
} as unknown as SessionCore
const reads = {
  account: fixed("account", {}),
  token: fixed("token", {}),
  balanceStore: {},
  resolveTag: unread,
  contactsByL2: unread,
  transactions: unread,
  endpointScope: () => undefined,
  secretKey: async () => undefined,
  linkFor: unread,
} as unknown as AccountReads
const page = {
  fpcRefuel: fixed("fpcRefuel", { refuel: unread }),
  prover: { runBackground: unread },
  now: () => 0,
}

/** A session whose front builds the account's scan and sweep when `signedIn`. */
function open(signedIn: boolean, parts: FrontWork["parts"] = {}) {
  let account: AccountScan | undefined
  let fees: FeeWork | undefined
  const detection = task("registrationDetection", { needs: {}, every: "once", run: async () => {} })
  const features = sessionTasks(page, (_, build, shared) => {
    account = signedIn ? build(reads) : undefined
    fees = shared
    return {
      tasks: [shared.refuels, ...(account ? [account.scan.task, account.paylinks.task] : [])],
      named: { registrationDetection: detection },
      parts,
      started() {},
      close() {},
    }
  })(core)
  return { features, account, fees }
}

it("gives a visitor's session a sweep that never reads", () => {
  const { paylinkSweep } = open(false).features.parts
  expect([paylinkSweep.rescanned.get(), paylinkSweep.checking.get()]).toEqual([undefined, false])
})

it("leaves a part the front builds on its first read unbuilt until it is read", () => {
  let built = 0
  const parts = {
    get feed() {
      return ++built
    },
  }
  const { features } = open(false, parts)
  expect(built).toBe(0)
  expect((features.parts as unknown as typeof parts).feed).toBe(1)
})

it("owes the session's refuels to the Task its front lists", () => {
  const { features, fees } = open(false)
  expect(features.parts.oweFpcRefuel).toBe(fees?.oweFpcRefuel)
  expect(features.tasks).toContain(fees?.refuels)
})

it("gives an account's session the sweep its front built for the account", () => {
  const { features, account } = open(true)
  expect(features.parts.paylinkSweep).toBe(account?.paylinks)
})
