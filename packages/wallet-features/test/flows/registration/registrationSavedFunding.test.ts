/**
 * The saved-funding Task: a transfer an earlier build saved is cleared once the chain shows it never
 * lands, or once it landed and the rail sees funds at the address, and kept until then, so Home's
 * sheet holds new funding meanwhile. Nothing saved, no L1.
 */
import { afterEach, expect, it } from "vitest"
import { TransactionReceiptNotFoundError, type Hex } from "viem"
import {
  createRegistrations,
  createSipaDeposits,
  encodeRecord,
  memoryBackend,
  openDatabase,
  registrationId,
  sipaDepositId,
  startRuntime,
  type PendingRegistrationRecord,
  type Runtime,
} from "@obsidion/front-core/headless"
import { sessions } from "../../../../front-core/test/engine/taskTable"
import { registrationSavedFunding } from "../../../src/flows/registration/registrationTasks"

const NOW = 1_700_000_000_000
const TX = ("0x" + "7e".repeat(32)) as Hex
const record = {
  account: "0x00000000000000000000000000000000000000aa",
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  nameHash: ("0x" + "77".repeat(32)) as Hex,
  l2Address: ("0x" + "cd".repeat(32)) as Hex,
  r1Key: { qx: ("0x" + "a1".repeat(32)) as Hex, qy: ("0x" + "a2".repeat(32)) as Hex },
  credentialId: "Y3JlZC1pZC0wMDE",
  tag: "alice",
  l1ChainId: 11155111,
  fee: "1",
  beneficiary: "0x00000000000000000000000000000000000000aa",
  depositToken: ("0x" + "bb".repeat(20)) as Hex,
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: NOW,
} as PendingRegistrationRecord
const saved = { txHash: TX, at: NOW, from: record.account as Hex, nonce: 3 }

/** What the node answers for the saved transfer: its receipt, if mined, and its sender's nonce. */
interface Chain {
  receipt?: "success" | "reverted"
  confirmed: number
  /** What the rail last saw the address hold, raw units; unset while it holds no record of it. */
  held?: string
  /** What the address holds of its deposit token on L1 now; none when unset. */
  onL1?: bigint
}

const ended: Runtime[] = []
afterEach(() => ended.splice(0).forEach((r) => r.stop()))

/** The Task over one registration, its record laid over with over, on a node answering chain. */
async function savedFunding(over: Partial<PendingRegistrationRecord>, chain: Chain) {
  const root = openDatabase(memoryBackend())
  const db = root.scoped("webwallet.ns.")
  const now = () => NOW
  const deposits = createSipaDeposits({ db, account: true, now })
  const registrations = createRegistrations({ db, legacy: root, deposits, account: true, now })
  await db.write(async (w) => {
    w.put(
      "acct/registrations/" + registrationId(record.sipaAddress),
      encodeRecord({ ...record, ...over }),
    )
    if (chain.held !== undefined)
      w.put(
        "acct/sipaDeposits/" + sipaDepositId(record.sipaAddress),
        encodeRecord({
          sipaAddress: record.sipaAddress,
          phase: "resolved",
          networkId: "0xnet",
          amount: "0",
          startTime: 1,
          heldBalance: chain.held,
        }),
      )
  })
  await Promise.all([registrations.ready, deposits.ready])
  const reads = { count: 0 }
  const task = registrationSavedFunding({
    registrations,
    sipaDeposits: deposits,
    now,
    l1Client: () =>
      ({
        getTransaction: async () => {
          throw new Error("the save carries its sender and nonce")
        },
        getTransactionCount: async () => {
          reads.count++
          return chain.confirmed
        },
        getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
          if (!chain.receipt) throw new TransactionReceiptNotFoundError({ hash })
          return { status: chain.receipt } as never
        },
        readContract: async ({ address, args }: { address: Hex; args: readonly Hex[] }) =>
          address === record.depositToken && args[0] === record.sipaAddress ? chain.onL1 ?? 0n : 0n,
      } as never),
  })
  const runs = sessions((tasks, deps) => {
    const runtime = startRuntime(tasks, deps)
    ended.push(runtime)
    return runtime
  })
  runs.tasks.push(task)
  runs.start()
  const stored = () => registrations.view.get().records[0]
  return { runtime: () => ended.at(-1)!, task, reads, stored }
}

it.each<[string, Chain, boolean]>([
  [
    "replaced or dropped, unmined with its sender's nonce past it, is cleared",
    { confirmed: 4 },
    true,
  ],
  [
    "replaced by one that paid is kept while the rail sees nothing at the address",
    { confirmed: 4, onL1: 5n },
    false,
  ],
  [
    "replaced by one that paid is kept while the rail sees the address empty",
    { confirmed: 4, onL1: 5n, held: "0" },
    false,
  ],
  [
    "replaced by one that paid is cleared once the rail sees its funds",
    { confirmed: 4, onL1: 5n, held: "5" },
    true,
  ],
  ["that reverted is cleared", { receipt: "reverted", confirmed: 4 }, true],
  ["still pending, its sender's nonce not yet past it, is kept", { confirmed: 3 }, false],
  [
    "that landed is kept while the rail sees nothing at the address",
    { receipt: "success", confirmed: 4 },
    false,
  ],
  [
    "that landed is kept while the rail sees the address empty",
    { receipt: "success", confirmed: 4, held: "0" },
    false,
  ],
  [
    "that landed is cleared once the rail sees funds at the address, even short of the ask",
    { receipt: "success", confirmed: 4, held: "1" },
    true,
  ],
])("a saved transfer %s", async (_, chain, cleared) => {
  const r = await savedFunding({ submittedFunding: saved }, chain)
  await r.runtime().wake(r.task)
  expect(r.reads.count).toBeGreaterThan(0)
  expect(r.stored().submittedFunding).toEqual(cleared ? undefined : saved)
})

it("reads no L1 while no transfer is saved, or once the record is funded", async () => {
  for (const over of [{}, { submittedFunding: saved, fundedAt: NOW }]) {
    const r = await savedFunding(over, { confirmed: 4 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(r.reads.count).toBe(0)
    expect(r.stored().submittedFunding).toEqual(over.submittedFunding)
  }
})
