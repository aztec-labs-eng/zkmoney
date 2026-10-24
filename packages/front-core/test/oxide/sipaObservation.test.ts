// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiItem,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { MigrationExecutorAbi } from "@oxide/l1-contracts"
import { isDirectMigrationDeposit } from "../../../sdk/src/services/sipaChain.js"

const h = vi.hoisted(() => ({
  readPortalDeposits: vi.fn(),
  readTokenTransfers: vi.fn(),
  readSipaBalancesMany: vi.fn(),
  isDirectMigrationDeposit: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => ({
  readPortalDeposits: h.readPortalDeposits,
  readTokenTransfers: h.readTokenTransfers,
  readSipaBalancesMany: h.readSipaBalancesMany,
  isDirectMigrationDeposit: h.isDirectMigrationDeposit,
}))

import { observeSipas } from "../../src/oxide/sipaObservation"

const PORTAL = "0x00000000000000000000000000000000000000a0" as Address
const DAI = "0x00000000000000000000000000000000000000d1" as Address
const RELAYER = "0x00000000000000000000000000000000000000e1" as Address
const SIPA_A = "0x00000000000000000000000000000000000000aa" as Address
const SIPA_B = "0x00000000000000000000000000000000000000bb" as Address
const COMMIT_A = `0x${"0a".repeat(32)}` as Hex
const COMMIT_B = `0x${"0b".repeat(32)}` as Hex
const HEAD = 1_000n

const deposit = (
  commitment: Hex,
  index: bigint,
  txHash: Hex,
  blockNumber = 900n,
  portal: Address = PORTAL,
) => ({
  portal,
  recipientCommitment: commitment,
  amount: 10n * index,
  key: `0x${index.toString(16).padStart(64, "0")}` as Hex,
  index,
  blockNumber,
  txHash,
  logIndex: 0,
})
const transfer = (from: Address, to: Address, txHash: Hex, value = 5n) => ({
  token: DAI,
  from,
  to,
  value,
  blockNumber: 900n,
  txHash,
  logIndex: 1,
})

const receiptLog = (address: Address, topics: Hex[], data: Hex) => ({
  address,
  topics,
  data,
  blockNumber: 900n,
  transactionHash: `0x${"00".repeat(32)}` as Hex,
  logIndex: 0,
  blockHash: `0x${"00".repeat(32)}` as Hex,
  transactionIndex: 0,
  removed: false,
})
const sweepLog = (sipa: Address, index: bigint) =>
  receiptLog(
    sipa,
    encodeEventTopics({ abi: [parseAbiItem("event Sweep(uint256 index, uint256 amount)")] }),
    encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [index, 5n]),
  )
const migratedLog = (recipientCommitment: Hex, migrated: bigint) =>
  receiptLog(
    "0x00000000000000000000000000000000000000e2",
    encodeEventTopics({
      abi: MigrationExecutorAbi,
      eventName: "Migrated",
      args: { recipientCommitment },
    }),
    encodeAbiParameters(
      [{ type: "uint8" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }],
      [1, migrated, zeroAddress, 0n],
    ),
  )
/** A client whose transactions' receipts hold `logs`, by hash. */
const receipts = (logs: Record<Hex, ReturnType<typeof receiptLog>[]>) => ({
  getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) => ({ logs: logs[hash] ?? [] })),
})

beforeEach(() => {
  h.readPortalDeposits.mockReset().mockResolvedValue([])
  h.readTokenTransfers.mockReset().mockResolvedValue([])
  h.readSipaBalancesMany.mockReset().mockResolvedValue(new Map())
  h.isDirectMigrationDeposit.mockReset().mockImplementation(isDirectMigrationDeposit)
})

describe("observeSipas", () => {
  it("gives each SIPA the deposits to its commitment, with their claim inputs", async () => {
    h.readPortalDeposits.mockResolvedValue([
      deposit(COMMIT_A, 7n, "0x01"),
      deposit(COMMIT_B, 8n, "0x02"),
    ])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_A, RELAYER, "0x01"), transfer(SIPA_B, RELAYER, "0x02")] : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false },
        { address: SIPA_B, commitment: COMMIT_B, fromBlock: 800n, inflows: false },
      ],
    })

    expect(h.readPortalDeposits).toHaveBeenCalledOnce()
    expect(h.readPortalDeposits).toHaveBeenCalledWith(
      {},
      [PORTAL],
      [COMMIT_A, COMMIT_B],
      800n,
      HEAD,
    )
    expect(observed.get(SIPA_A)!.sweeps).toEqual([
      {
        portal: PORTAL,
        index: 7n,
        amount: 70n,
        messageKey: deposit(COMMIT_A, 7n, "0x01").key,
        blockNumber: 900n,
        txHash: "0x01",
      },
    ])
    expect(observed.get(SIPA_B)!.sweeps.map((s) => s.index)).toEqual([8n])
  })

  it("reads every portal in one read per window and names the portal each sweep deposited to", async () => {
    const OTHER = "0x00000000000000000000000000000000000000a2" as Address
    h.readPortalDeposits.mockResolvedValue([
      deposit(COMMIT_A, 7n, "0x01"),
      deposit(COMMIT_A, 9n, "0x02", 900n, OTHER),
    ])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_A, RELAYER, "0x01"), transfer(SIPA_A, RELAYER, "0x02")] : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL, OTHER],
      tokens: [DAI],
      head: HEAD,
      subjects: [{ address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false }],
    })

    expect(h.readPortalDeposits).toHaveBeenCalledOnce()
    expect(h.readPortalDeposits).toHaveBeenCalledWith({}, [PORTAL, OTHER], [COMMIT_A], 800n, HEAD)
    expect(observed.get(SIPA_A)!.sweeps.map((s) => [s.portal, s.index])).toEqual([
      [PORTAL, 7n],
      [OTHER, 9n],
    ])
  })

  it("names the SIPA that swept a shared commitment by the transfer out in the deposit's transaction", async () => {
    h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, "0x01")])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_B, RELAYER, "0x01")] : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false },
        { address: SIPA_B, commitment: COMMIT_A, fromBlock: 800n, inflows: false },
      ],
    })

    expect(observed.get(SIPA_A)!.sweeps).toEqual([])
    expect(observed.get(SIPA_B)!.sweeps.map((s) => s.index)).toEqual([7n])
  })

  it("reads a transfer out with no sweep in its transaction as a recovery", async () => {
    h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, "0x01")])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from"
        ? [
            transfer(SIPA_A, RELAYER, "0x01"),
            transfer(SIPA_A, "0x00000000000000000000000000000000000000f0", "0x02"),
          ]
        : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [{ address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false }],
    })

    expect(observed.get(SIPA_A)!.outflows).toHaveLength(2)
    expect(observed.get(SIPA_A)!.recoveries.map((r) => r.txHash)).toEqual(["0x02"])
  })

  it("reads what funded only the SIPAs that ask, and leaves the rest without inflows", async () => {
    h.readTokenTransfers.mockImplementation(
      async (_c: unknown, _t: unknown, side: string, sipas: Address[]) =>
        side === "to"
          ? sipas.map((sipa) =>
              transfer("0x00000000000000000000000000000000000000c0", sipa, "0x03"),
            )
          : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: true },
        { address: SIPA_B, commitment: COMMIT_B, fromBlock: 800n, inflows: false },
      ],
    })

    const inflowReads = h.readTokenTransfers.mock.calls.filter((c) => c[2] === "to")
    expect(inflowReads.map((c) => c[3])).toEqual([[SIPA_A]])
    expect(observed.get(SIPA_A)!.inflows).toHaveLength(1)
    expect(observed.get(SIPA_B)!.inflows).toBeUndefined()
  })

  it("reads each window once for all its SIPAs, and SIPAs sharing a commitment from the earliest", async () => {
    await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 990n, inflows: false },
        { address: SIPA_B, commitment: COMMIT_A, fromBlock: 10n, inflows: false },
        {
          address: "0x00000000000000000000000000000000000000cc",
          commitment: COMMIT_B,
          fromBlock: 990n,
          inflows: false,
        },
      ],
    })

    const windows = h.readPortalDeposits.mock.calls.map((c) => [c[2], c[3]])
    expect(windows.sort((a, b) => Number(a[1] - b[1]))).toEqual(
      expect.arrayContaining([
        [[COMMIT_A, COMMIT_A], 10n],
        [[COMMIT_B], 990n],
      ]),
    )
    expect(h.readSipaBalancesMany).toHaveBeenCalledOnce()
  })

  it("leaves out the SIPAs of a window that failed, and observes the rest", async () => {
    h.readPortalDeposits.mockImplementation(
      async (_c: unknown, _p: unknown, _commitments: Hex[], from: bigint) => {
        if (from === 10n) throw new Error("request failed")
        return [deposit(COMMIT_B, 8n, "0x02")]
      },
    )
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_B, RELAYER, "0x02")] : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 10n, inflows: false },
        { address: SIPA_B, commitment: COMMIT_B, fromBlock: 990n, inflows: false },
      ],
    })

    expect(observed.has(SIPA_A)).toBe(false)
    expect(observed.get(SIPA_B)!.sweeps.map((s) => s.index)).toEqual([8n])
  })

  it("hands back a deposit to a tracked commitment that no tracked SIPA sent", async () => {
    h.readPortalDeposits.mockResolvedValue([
      deposit(COMMIT_A, 7n, "0x01"),
      deposit(COMMIT_A, 8n, "0x02"),
    ])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_A, RELAYER, "0x01")] : [],
    )

    const { observed, strays } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [
        { address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false },
        { address: SIPA_B, commitment: COMMIT_A, fromBlock: 800n, inflows: false },
      ],
    })

    expect(observed.get(SIPA_A)!.sweeps.map((s) => s.index)).toEqual([7n])
    expect(strays.map((d) => d.index)).toEqual([8n])
  })

  it("leaves holdings unknown when their read fails, and still observes the logs", async () => {
    h.readSipaBalancesMany.mockRejectedValue(new Error("rpc down"))
    h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, "0x01")])
    h.readTokenTransfers.mockImplementation(async (_c: unknown, _t: unknown, side: string) =>
      side === "from" ? [transfer(SIPA_A, RELAYER, "0x01")] : [],
    )

    const { observed } = await observeSipas({} as never, {
      portals: [PORTAL],
      tokens: [DAI],
      head: HEAD,
      subjects: [{ address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false }],
    })

    expect(observed.get(SIPA_A)!.balances).toBeUndefined()
    expect(observed.get(SIPA_A)!.sweeps).toHaveLength(1)
  })

  // A receipt is read once per deposit for good, so each case below uses its own transaction.
  describe("a migration's direct deposit", () => {
    const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
    const subjectA = { address: SIPA_A, commitment: COMMIT_A, fromBlock: 800n, inflows: false }
    const observe = (client: object, subjects = [subjectA]) =>
      observeSipas(client as never, { portals: [PORTAL], tokens: [DAI], head: HEAD, subjects })

    it("is the sweep of the one tracked SIPA with its commitment, though that SIPA sent nothing", async () => {
      h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, tx(0xd1))])
      const client = receipts({ [tx(0xd1)]: [migratedLog(COMMIT_A, 70n)] })

      const { observed, strays } = await observe(client)
      await observe(client)

      expect(observed.get(SIPA_A)!.sweeps.map((s) => [s.index, s.amount])).toEqual([[7n, 70n]])
      expect(observed.get(SIPA_A)!.recoveries).toEqual([])
      expect(strays).toEqual([])
      expect(client.getTransactionReceipt).toHaveBeenCalledOnce()
    })

    it("leaves an untracked SIPA's sweep under the same commitment in its transaction a stray", async () => {
      const untracked = "0x00000000000000000000000000000000000000cc" as Address
      h.readPortalDeposits.mockResolvedValue([
        deposit(COMMIT_A, 7n, tx(0xd2)),
        { ...deposit(COMMIT_A, 8n, tx(0xd2)), logIndex: 1 },
      ])
      const client = receipts({ [tx(0xd2)]: [sweepLog(untracked, 8n), migratedLog(COMMIT_A, 70n)] })

      const { observed, strays } = await observe(client)

      expect(observed.get(SIPA_A)!.sweeps.map((s) => s.index)).toEqual([7n])
      expect(strays.map((d) => d.index)).toEqual([8n])
    })

    it("is a stray when several tracked SIPAs share its commitment", async () => {
      h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, tx(0xd3))])
      const client = receipts({ [tx(0xd3)]: [migratedLog(COMMIT_A, 70n)] })

      const { observed, strays } = await observe(client, [
        subjectA,
        { ...subjectA, address: SIPA_B },
      ])

      expect(observed.get(SIPA_A)!.sweeps).toEqual([])
      expect(observed.get(SIPA_B)!.sweeps).toEqual([])
      expect(strays.map((d) => d.index)).toEqual([7n])
      expect(client.getTransactionReceipt).not.toHaveBeenCalled()
    })

    it("fails the observation while its transaction cannot be read, and reads it on the next pass", async () => {
      h.readPortalDeposits.mockResolvedValue([deposit(COMMIT_A, 7n, tx(0xd4))])
      const client = receipts({ [tx(0xd4)]: [migratedLog(COMMIT_A, 70n)] })
      client.getTransactionReceipt.mockRejectedValueOnce(new Error("rpc down"))

      // As a stray it would be left behind once the cursor moves past it.
      await expect(observe(client)).rejects.toThrow("rpc down")

      const next = await observe(client)
      expect(next.observed.get(SIPA_A)!.sweeps.map((s) => s.index)).toEqual([7n])
      expect(next.strays).toEqual([])
      expect(client.getTransactionReceipt).toHaveBeenCalledTimes(2)
    })
  })
})
