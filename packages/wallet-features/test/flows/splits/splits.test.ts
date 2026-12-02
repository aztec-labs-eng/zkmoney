// @vitest-environment node
/**
 * A split share's paid state has one owner, its request: a confirm writes only the request, and
 * `splitsPublish` publishes the share from it. A cancel commits the split and its requests together.
 */
import { afterEach, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  createRequests,
  createSplits,
  memoryBackend,
  memoryStore,
  openDatabase,
  splitLinkKey,
  splitShareRequestId,
  splitShareRows,
  startRuntime,
  WalletError,
  type Requests,
  type Split,
} from "@obsidion/front-core/headless"
import { bundledLinkLocator } from "@obsidion/sdk"
import {
  cancelSplit,
  confirmSharePaid,
  splitTasks,
  type SplitSession,
} from "../../../src/flows/splits/splits"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"

const NET = "0xnet"
const SECRET = new Fr(7n)
const SPLIT: Split = {
  createdAt: 0,
  note: "Dinner",
  token: { address: "0x" + "aa".repeat(32), decimals: 6, symbol: "USDC" },
  requester: { tag: "joe" },
  mineAtomic: 10_000_000n,
  shares: [
    { payer: { tag: "ada" }, amountAtomic: 10_000_000n, state: "owed" },
    { payer: { name: "Sam" }, amountAtomic: 10_000_000n, state: "owed" },
  ],
  cancelled: false,
}
const { seed } = splitLinkKey(SECRET, 0)
const requestOf = (share: number) => splitShareRequestId(seed, share)

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/** An account session holding split 0 and its owed share requests, over a chain with no splits. */
async function seeded() {
  const db = openDatabase(memoryBackend())
  const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false })
  const requests = createRequests({ db, payments: payments.readonly })
  const splits = createSplits({ db })
  const node = {
    getPrivateLogsByTags: async ({ tags }: { tags: unknown[] }) => tags.map(() => []),
  }
  const wallet = later<unknown>("wallet")
  const contractService = later<unknown>("contractService")
  const account = later<unknown>("account")
  wallet.ready({ node, networkId: NET })
  contractService.ready(bundledLinkLocator)
  account.ready({})
  const session = {
    db,
    requests,
    splits,
    auth: { getSecretKey: async () => SECRET },
    wallet: wallet.service,
    contractService: contractService.service,
    account: account.service,
    operations: { begin: async () => undefined },
    page: {
      now: () => 0,
      platform: { passkey: { isCancelled: () => false } },
      prover: { runUserFlow: () => new Promise(() => {}) },
    },
  } as unknown as SplitSession
  await Promise.all([requests.ready, splits.ready])
  await db.write(async (w) => {
    await splits.apply(
      { type: "saved", index: 0, version: 1, operationId: "split_0_1", ...SPLIT },
      w,
    )
    for (const row of splitShareRows(SPLIT, 0, seed, NET)) await requests.add(row, w)
  })
  ends.push(
    requests.view.subscribe(() => {}),
    splits.view.subscribe(() => {}),
  )
  return { session, requests, splits }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

it("confirms a share by its request alone, and the Task publishes it paid another way, never owed", async () => {
  const { session, requests, splits } = await seeded()
  await confirmSharePaid(session, 0, 1)
  expect((await requests.all()).find((r) => r.id === requestOf(1))).toMatchObject({
    status: "fulfilled",
    paidOutside: true,
  })
  expect(splits.view.get().records).toMatchObject([
    { version: 1, shares: [{ state: "owed" }, { state: "owed" }] },
  ])

  const saved: [number, string][] = []
  ends.push(
    splits.view.subscribe(() => {
      const record = splits.view.get().records[0]
      if (record) saved.push([record.version, record.shares[1]!.state])
    }),
  )
  const h = sessions(startRuntime)
  h.tasks.push(...splitTasks(session))
  h.start()
  ends.push(h.end)
  await vi.waitFor(() => expect(splits.view.get().records[0]?.version).toBe(2))
  await settled()
  expect(splits.view.get().records).toMatchObject([
    {
      version: 2,
      operationId: expect.stringMatching(/^split_0_2_/),
      shares: [{ state: "owed" }, { state: "paidOutside" }],
    },
  ])
  expect(saved.filter(([version]) => version > 1)).toEqual(
    saved.filter(([version, state]) => version > 1 && state === "paidOutside"),
  )
})

it("cancels the split and its owed requests in one write, or neither when a request's cancel fails", async () => {
  const { session, requests, splits } = await seeded()
  const statuses = () =>
    Promise.all([0, 1].map(async (share) => (await requests.get(requestOf(share)))?.status))
  const refusing: Requests = {
    ...requests,
    cancel: (id, w) =>
      id === requestOf(1)
        ? Promise.reject(new WalletError("unknown", "cancel failed"))
        : requests.cancel(id, w),
  }

  await expect(cancelSplit({ ...session, requests: refusing }, 0)).rejects.toThrow()
  expect(splits.view.get().records).toMatchObject([{ version: 1, cancelled: false }])
  expect(await statuses()).toEqual(["pending", "pending"])

  await cancelSplit(session, 0)
  expect(splits.view.get().records).toMatchObject([{ version: 2, cancelled: true }])
  expect(await statuses()).toEqual(["cancelled", "cancelled"])
})
