/**
 * The builder joins a front's part of a session to the account's shared scan and link sweep: a
 * visitor's session has no sweep to read, an account's reads the one its front built, and a part
 * the front builds on its first read stays unbuilt until then.
 */
import { expect, it } from "vitest"
import {
  balanceScope,
  checkSpentViaPaylinkService,
  createTagForwardResolver,
  createTransferEventSource,
  createWalletSyncSource,
  fixed,
  memoryStore,
  rebuildPaylinks,
  sweepLinks,
  task,
  transferScan,
  within,
  type SessionCore,
} from "@obsidion/front-core/headless"
import {
  sessionTasks,
  type AccountReads,
  type AccountScan,
  type FrontWork,
} from "../../src/engine/sessionTasks"

const unread = () => {
  throw new Error("read only once a Task runs")
}
const engine = {
  memoryStore,
  task,
  within,
  transferScan,
  createWalletSyncSource,
  createTagForwardResolver,
  balanceScope,
  rebuildPaylinks,
  sweepLinks,
  checkSpentViaPaylinkService,
  createTransferEventSource,
  syncCoordinator: unread,
  paylinkService: unread,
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

/** A session whose front builds the account's scan and sweep when `signedIn`. */
function open(signedIn: boolean, parts: FrontWork["parts"] = {}) {
  let account: AccountScan | undefined
  const detection = task("registrationDetection", { needs: {}, every: "once", run: async () => {} })
  const features = sessionTasks(engine, (_, build) => {
    account = signedIn ? build(reads) : undefined
    return {
      tasks: account ? [account.scan.task, account.paylinks.task] : [],
      named: { registrationDetection: detection },
      parts,
      started() {},
      close() {},
    }
  })(core)
  return { features, account }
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

it("gives an account's session the sweep its front built for the account", () => {
  const { features, account } = open(true)
  expect(features.parts.paylinkSweep).toBe(account?.paylinks)
})
