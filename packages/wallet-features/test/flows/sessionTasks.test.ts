/**
 * The builder joins a front's part of a session to the account's shared scan and link sweep, the
 * shared fee refuel and the operations' Tasks: a visitor's session has no sweep to read, an
 * account's reads the one its front built, the session owes refuels to the Task its front lists,
 * the front lists the operations' Tasks, and a part the front builds on its first read stays
 * unbuilt until then.
 */
import { expect, it } from "vitest"
import { fixed, memoryStore, task, type SessionCore } from "@obsidion/front-core/headless"
import {
  sessionTasks,
  type AccountReads,
  type AccountScan,
  type FrontWork,
  type SessionPage,
  type SharedWork,
} from "../../src/flows/sessionTasks"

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
  operations: {},
  withdrawals: {},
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
  fpcRefuelCursors: { get: unread, save: unread },
  prover: { runBackground: unread, progress: memoryStore({ stages: {} }).readonly },
  activeSince: memoryStore(0).readonly,
  now: () => 0,
  seconds: memoryStore(0).readonly,
} as unknown as SessionPage

/** A session whose front builds the account's scan and sweep when `signedIn`. */
function open(signedIn: boolean, parts = {} as FrontWork["parts"]) {
  let account: AccountScan | undefined
  let shared: SharedWork | undefined
  const detection = task("registrationDetection", { needs: {}, every: "once", run: async () => {} })
  const features = sessionTasks(page, (_, build, work) => {
    account = signedIn ? build(reads) : undefined
    shared = work
    const { fees, operations } = work
    return {
      tasks: [
        fees.refuels,
        operations.provingMarks,
        operations.settle,
        operations.interruptedSweep,
        ...(account ? [account.scan.task, account.paylinks.task] : []),
      ],
      named: { registrationDetection: detection } as FrontWork["named"],
      parts,
      started() {},
      close() {},
    }
  })(core)
  return { features, account, shared }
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
  const { features } = open(false, parts as unknown as FrontWork["parts"])
  expect(built).toBe(0)
  expect((features.parts as unknown as typeof parts).feed).toBe(1)
})

it("owes the session's refuels to the Task its front lists", () => {
  const { features, shared } = open(false)
  expect(features.parts.oweFpcRefuel).toBe(shared?.fees.oweFpcRefuel)
  expect(features.tasks).toContain(shared?.fees.refuels)
})

it("hands the front the operations' Tasks to list", () => {
  const { features, shared } = open(false)
  const { provingMarks, settle, interruptedSweep } = shared!.operations
  expect(features.tasks).toEqual(expect.arrayContaining([provingMarks, settle, interruptedSweep]))
  expect(new Set([provingMarks, settle, interruptedSweep]).size).toBe(3)
})

it("gives an account's session the sweep its front built for the account", () => {
  const { features, account } = open(true)
  expect(features.parts.paylinkSweep).toBe(account?.paylinks)
})
