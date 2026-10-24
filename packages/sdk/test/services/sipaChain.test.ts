import { describe, expect, it, vi } from "vitest"
import type { Address, Hex, PublicClient } from "viem"
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, zeroAddress } from "viem"
import { MigrationExecutorAbi } from "@oxide/l1-contracts"
import {
  isDirectMigrationDeposit,
  readPortalDeposits,
  readSweptSipa,
  readTokenTransfers,
  SIPA_TOPICS_PER_FILTER,
} from "../../src/services/sipaChain.js"

const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334" as Address
const OTHER_PORTAL = "0x00000000000000000000000000000000000000a2" as Address
const DAI = "0x00000000000000000000000000000000000000d1" as Address
const USDC = "0x00000000000000000000000000000000000000d2" as Address
const hex = (n: number, size: number) => `0x${n.toString(16).padStart(size * 2, "0")}` as Hex

describe("readPortalDeposits", () => {
  it("filters every portal by commitment topic, one filter per chunk, and returns logs in chain order", async () => {
    const commitments = Array.from({ length: SIPA_TOPICS_PER_FILTER + 1 }, (_, i) => hex(i + 1, 32))
    const getContractEvents = vi.fn(async (request: { args: { recipientCommitment: Hex[] } }) =>
      request.args.recipientCommitment.length === 1
        ? [
            {
              address: PORTAL,
              args: {
                recipientCommitment: commitments.at(-1),
                amount: 9n,
                key: hex(7, 32),
                index: 3n,
              },
              blockNumber: 10n,
              transactionHash: hex(1, 32),
              logIndex: 4,
            },
          ]
        : [
            {
              address: OTHER_PORTAL,
              args: { recipientCommitment: commitments[0], amount: 5n, key: hex(8, 32), index: 2n },
              blockNumber: 10n,
              transactionHash: hex(2, 32),
              logIndex: 1,
            },
          ],
    )
    const client = { getContractEvents } as unknown as PublicClient

    const deposits = await readPortalDeposits(client, [PORTAL, OTHER_PORTAL], commitments, 1n, 20n)

    expect(getContractEvents).toHaveBeenCalledTimes(2)
    for (const [request] of getContractEvents.mock.calls) {
      expect(request).toMatchObject({
        address: [PORTAL, OTHER_PORTAL],
        eventName: "Deposit",
        fromBlock: 1n,
        toBlock: 20n,
      })
    }
    expect(getContractEvents.mock.calls.map(([r]) => r.args.recipientCommitment.length)).toEqual([
      SIPA_TOPICS_PER_FILTER,
      1,
    ])
    expect(deposits.map((d) => [d.portal, d.index, d.amount, d.key])).toEqual([
      [OTHER_PORTAL, 2n, 5n, hex(8, 32)],
      [PORTAL, 3n, 9n, hex(7, 32)],
    ])
  })
})

describe("readTokenTransfers", () => {
  it("names the SIPAs in the indexed side and the tokens in the address list", async () => {
    const sipa = hex(0xab, 20) as Address
    const getContractEvents = vi.fn(async () => [
      {
        address: USDC,
        args: { from: sipa, to: PORTAL, value: 4n },
        blockNumber: 12n,
        transactionHash: hex(3, 32),
        logIndex: 0,
      },
    ])
    const client = { getContractEvents } as unknown as PublicClient

    const flows = await readTokenTransfers(client, [DAI, USDC], "from", [sipa, sipa], 5n, 15n)

    expect(getContractEvents).toHaveBeenCalledOnce()
    expect(getContractEvents.mock.calls[0]![0]).toMatchObject({
      address: [DAI, USDC],
      eventName: "Transfer",
      args: { from: [sipa] },
    })
    expect(flows).toEqual([
      {
        token: USDC,
        from: sipa,
        to: PORTAL,
        value: 4n,
        blockNumber: 12n,
        txHash: hex(3, 32),
        logIndex: 0,
      },
    ])
  })

  it("reads nothing for no SIPAs", async () => {
    const getContractEvents = vi.fn()
    const client = { getContractEvents } as unknown as PublicClient
    await expect(readTokenTransfers(client, [DAI], "to", [], 0n, 1n)).resolves.toEqual([])
    expect(getContractEvents).not.toHaveBeenCalled()
  })
})

const sweepEvent = parseAbiItem("event Sweep(uint256 index, uint256 amount)")
const sweepLog = (address: Address, index: bigint) => ({
  address,
  topics: encodeEventTopics({ abi: [sweepEvent], eventName: "Sweep" }),
  data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [index, 5n]),
  blockNumber: 1n,
  transactionHash: hex(9, 32),
  logIndex: 0,
  blockHash: hex(1, 32),
  transactionIndex: 0,
  removed: false,
})
const receipt = (logs: unknown[]) =>
  ({ getTransactionReceipt: vi.fn(async () => ({ logs })) } as unknown as PublicClient)

describe("readSweptSipa", () => {
  it("names the SIPA whose Sweep carries the deposit's index", async () => {
    const a = hex(0xaa, 20) as Address
    const b = hex(0xbb, 20) as Address
    const client = receipt([sweepLog(a, 3n), sweepLog(b, 4n)])

    expect(await readSweptSipa(client, hex(9, 32), 4n)).toBe(b)
    expect(await readSweptSipa(client, hex(9, 32), 5n)).toBeUndefined()
  })
})

describe("isDirectMigrationDeposit", () => {
  const commitment = hex(0xc0, 32)
  const deposit = { txHash: hex(9, 32), index: 4n, recipientCommitment: commitment, amount: 7n }
  const migratedLog = (recipientCommitment: Hex, migrated: bigint) => ({
    ...sweepLog(hex(0xe1, 20) as Address, 0n),
    topics: encodeEventTopics({
      abi: MigrationExecutorAbi,
      eventName: "Migrated",
      args: { recipientCommitment },
    }),
    data: encodeAbiParameters(
      [{ type: "uint8" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }],
      [1, migrated, zeroAddress, 0n],
    ),
  })
  const sipa = hex(0xaa, 20) as Address

  it("is a migration's deposit when its Migrated event carries the commitment and amount and no Sweep names it", async () => {
    expect(await isDirectMigrationDeposit(receipt([migratedLog(commitment, 7n)]), deposit)).toBe(
      true,
    )
    const besideAnotherSweep = receipt([sweepLog(sipa, 3n), migratedLog(commitment, 7n)])
    expect(await isDirectMigrationDeposit(besideAnotherSweep, deposit)).toBe(true)
  })

  it("is a SIPA's sweep when a Sweep names its index", async () => {
    const client = receipt([sweepLog(sipa, 4n), migratedLog(commitment, 7n)])
    expect(await isDirectMigrationDeposit(client, deposit)).toBe(false)
  })

  it("is not a migration's deposit when the Migrated event pays another amount or commitment", async () => {
    expect(await isDirectMigrationDeposit(receipt([migratedLog(commitment, 8n)]), deposit)).toBe(
      false,
    )
    const other = receipt([migratedLog(hex(0xc1, 32), 7n)])
    expect(await isDirectMigrationDeposit(other, deposit)).toBe(false)
  })

  it("is not a migration's deposit when the transaction holds no Migrated event", async () => {
    expect(await isDirectMigrationDeposit(receipt([]), deposit)).toBe(false)
  })
})
