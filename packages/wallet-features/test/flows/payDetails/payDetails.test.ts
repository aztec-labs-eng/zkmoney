// @vitest-environment node
/**
 * Saving the account's other ways to pay: an edit lands on the newest version, the chain's when
 * another device published past this one, and a version whose publish failed is published again.
 */
import { afterEach, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  createOperations,
  createPayDetails,
  encodePayDetails,
  memoryBackend,
  openDatabase,
  payDetailsLinkKey,
  startRuntime,
  type PayDetails,
} from "@obsidion/front-core/headless"
import { bundledLinkLocator, linkRecordPayloads, LinkKind, sealLinkPayload } from "@obsidion/sdk"
import {
  payDetailsPublish,
  savePayDetails,
  type PayDetailsSession,
} from "../../../src/flows/payDetails/payDetails"
import { withPayWay, type PayWayDraft } from "../../../src/flows/payDetails/payWays"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"

const SECRET = new Fr(7n)
const gb: PayWayDraft = {
  kind: "bank",
  country: "GB",
  format: "gb",
  name: "Joe Andrews",
  fields: { sortCode: "60-16-13", account: "3192 6819" },
}
const revolut: PayWayDraft = { kind: "app", app: "revolut", handle: "@joeandrews" }

const saved = (result: ReturnType<typeof withPayWay>): PayDetails => {
  if (!("details" in result)) throw new Error("not saved")
  return result.details
}

/** What this device holds: the bank account alone. */
const HERE = saved(withPayWay(undefined, gb))
/** What another device published after it: the bank account and a Revolut handle. */
const THERE = saved(withPayWay(HERE, revolut))

type Node = { getPrivateLogsByTags(args: { tags: unknown[] }): Promise<unknown[][]> }
const nothing: Node = { getPrivateLogsByTags: async ({ tags }) => tags.map(() => []) }

/** A chain holding `details` as version `version`, sealed under the account's real key. */
function chainWith(details: PayDetails, version: number): Node {
  const key = payDetailsLinkKey(SECRET)
  const logs = linkRecordPayloads({ version, bytes: encodePayDetails(details) }).map((part) => ({
    logData: [Fr.ZERO, ...sealLinkPayload(LinkKind.PayDetails, key, part)],
    txHash: "0x" + "01".repeat(32),
    blockNumber: 10,
  }))
  return { getPrivateLogsByTags: async ({ tags }) => tags.map((_, i) => (i === 0 ? logs : [])) }
}

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/** An account session holding HERE at version 1, over `node`. Its publishes never finish. */
async function seeded(node: Node) {
  const db = openDatabase(memoryBackend())
  const payDetails = createPayDetails({ db })
  const operations = createOperations({ db, now: () => 0 })
  const prover = {
    runUserFlow: vi.fn(() => new Promise(() => {})),
    runBackground: vi.fn(() => new Promise(() => {})),
  }
  const wallet = later<unknown>("wallet")
  const contractService = later<unknown>("contractService")
  const account = later<unknown>("account")
  wallet.ready({ node, networkId: "0xnet" })
  contractService.ready(bundledLinkLocator)
  account.ready({})
  const session = {
    db,
    payDetails,
    auth: { getSecretKey: async () => SECRET },
    wallet: wallet.service,
    contractService: contractService.service,
    account: account.service,
    operations,
    page: {
      now: () => 0,
      platform: { passkey: { isCancelled: () => false } },
      prover,
    },
  } as unknown as PayDetailsSession
  await Promise.all([payDetails.ready, operations.ready])
  await payDetails.apply({ type: "saved", version: 1, operationId: "pay-details_1", ...HERE })
  ends.push(payDetails.view.subscribe(() => {}))
  return { session, payDetails, operations, prover }
}

/**
 * Saves a Revolut handle as version 2, runs `meanwhile`, then boots again as a tab that closed
 * before the save was sent.
 */
async function savedThenReloaded(
  { session, operations }: Awaited<ReturnType<typeof seeded>>,
  meanwhile = () => {},
) {
  await savePayDetails(session, (newest) => withPayWay(newest, revolut))
  meanwhile()
  const h = sessions(startRuntime)
  h.tasks.push(...payDetailsPublish(session))
  h.start()
  ends.push(h.end)
  await new Promise((resolve) => setTimeout(resolve, 50))
  await operations.sweep(0, 0)
}

it("adds a way to the chain's newer version, so a way another device added stays", async () => {
  const { session, payDetails } = await seeded(chainWith(THERE, 2))
  const added = { kind: "app", app: "revolut", handle: "@joe" } as const
  const result = await savePayDetails(session, (newest) => withPayWay(newest, added))
  const methods = [{ id: 1 }, { id: 2, handle: "@joeandrews" }, { id: 3, handle: "@joe" }]
  expect(result).toMatchObject({ details: { lastId: 3, methods } })
  expect(payDetails.view.get().records).toMatchObject([{ version: 3, lastId: 3, methods }])
})

it("publishes the details again when the tab closed before their publish was sent", async () => {
  const seededSession = await seeded(nothing)
  const { payDetails } = seededSession
  await savedThenReloaded(seededSession)
  await vi.waitFor(() => expect(payDetails.view.get().records[0]?.version).toBe(3))
  expect(payDetails.view.get().records).toMatchObject([
    {
      version: 3,
      operationId: expect.stringMatching(/^pay-details_3_/),
      methods: [{ id: 1 }, { id: 2, handle: "@joeandrews" }],
    },
  ])
})

it("publishes for the Task as a background Operation, behind the user's and out of the bell", async () => {
  const seededSession = await seeded(nothing)
  const { payDetails, operations, prover } = seededSession
  await savedThenReloaded(seededSession)
  const [saved] = operations.ended.get()

  await vi.waitFor(() => expect(prover.runBackground).toHaveBeenCalledOnce())
  const published = payDetails.view.get().records[0]
  expect(published?.version).toBe(3)
  expect(prover.runUserFlow).toHaveBeenCalledOnce()
  expect(
    operations.view.get().records.find((r) => r.operationId === published?.operationId),
  ).toMatchObject({ background: true, state: "local" })
  expect(operations.running.get()).toEqual([])
  expect(operations.ended.get()).toEqual([saved])
  expect(saved).toMatchObject({ operationId: expect.stringMatching(/^pay-details_2_/) })
})

it("takes another device's newer version instead of publishing a failed one again", async () => {
  let chain = nothing
  const seededSession = await seeded({
    getPrivateLogsByTags: (args) => chain.getPrivateLogsByTags(args),
  })
  const { payDetails } = seededSession
  const theirs = saved(withPayWay(HERE, { ...revolut, handle: "@theirs" }))
  await savedThenReloaded(seededSession, () => void (chain = chainWith(theirs, 3)))
  await vi.waitFor(() => expect(payDetails.view.get().records[0]?.version).toBe(3))
  const [record] = payDetails.view.get().records
  expect(record).toMatchObject({ version: 3, methods: [{ id: 1 }, { id: 2, handle: "@theirs" }] })
  expect(record?.operationId).toBeUndefined()
})
