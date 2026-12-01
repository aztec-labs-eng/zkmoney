import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import {
  FpcRefuelDeposits,
  SCAN_BLOCKS,
  type RefuelCursor,
} from "../../../src/services/claimFpc/fpcRefuelDeposits.js"

const FPC = AztecAddress.fromBigIntUnsafe(0xfcn)
const SECRET = new Fr(7n)
const SECRET_HASH = (await computeSecretHash(SECRET)).toString()
const HEAD = 200_000n
const OLD_BLOCK = HEAD - SCAN_BLOCKS - 1_000n

describe("FpcRefuelDeposits", () => {
  it.each([
    ["a known floor", async () => 1n, 0n],
    ["no floor", async () => undefined, undefined],
  ])(
    "reaches a deposit older than the fallback window only from the floor: %s",
    async (_, floor, leaf) => {
      const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
      expect(await firstLeaf(scanner(fixture, floor))).toBe(leaf)
    },
  )

  it("reads at most SCAN_BLOCKS blocks a scan, and reaches an older deposit over later scans", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    const scan = scanner(fixture, async () => 1n)
    const reads: bigint[] = []
    let leaf: bigint | undefined
    while (leaf === undefined && reads.length < 4) {
      fixture.state.read = 0n
      leaf = await leafOf(scan)
      reads.push(fixture.state.read)
    }
    expect(leaf).toBe(0n)
    expect(reads).toEqual([SCAN_BLOCKS, SCAN_BLOCKS, SCAN_BLOCKS])
  })

  it("fails a scan whose floor read fails", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    let down = true
    const scan = scanner(fixture, async () => {
      if (down) throw new Error("manifest down")
      return 1n
    })
    await expect(scan()).rejects.toThrow("manifest down")

    down = false
    expect(await firstLeaf(scan)).toBe(0n)
  })

  it.each([
    ["the oldest one not consumed at the latest block", 3n, 2n],
    ["nothing while that one is not in the message tree yet", 2n, undefined],
  ])("returns %s", async (_, inserted, leaf) => {
    const fixture = chain([
      { block: 1_000n, index: 0n, consumed: "finalized" },
      { block: 2_000n, index: 1n, consumed: "latest" },
      { block: 3_000n, index: 2n },
    ])
    fixture.state.inserted = inserted
    expect(await leafOf(scanner(fixture, async () => 1n))).toBe(leaf)
  })

  it("starts a later scan at the oldest open deposit", async () => {
    const fixture = chain([
      { block: 1_000n, index: 0n, consumed: "finalized" },
      { block: OLD_BLOCK, index: 1n },
    ])
    const scan = scanner(fixture, async () => 1n)
    expect(await firstLeaf(scan)).toBe(1n)

    fixture.state.prunedBelow = OLD_BLOCK
    expect(await leafOf(scan)).toBe(1n)
  })

  it("finds a deposit again after an L2 reorg drops its claim", async () => {
    const pruned: Deposit = { block: 1_000n, index: 0n, consumed: "latest" }
    const fixture = chain([pruned, { block: 2_000n, index: 1n }])
    const scan = scanner(fixture, async () => 1n)
    expect(await leafOf(scan)).toBe(1n)

    pruned.consumed = undefined
    fixture.state.prunedBelow = 1_000n
    expect(await leafOf(scan)).toBe(0n)
  })

  it("finds a deposit an L1 reorg adds after the finalized block", async () => {
    const fixture = chain([])
    const scan = scanner(fixture, async () => 1n)
    expect(await firstLeaf(scan)).toBeUndefined()

    fixture.state.deposits.push({ block: fixture.state.finalized + 10n, index: 0n })
    fixture.state.prunedBelow = fixture.state.finalized
    expect(await leafOf(scan)).toBe(0n)
  })

  it("scans a new portal from the floor, not from the last portal's cursor", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    const scan = scanner(fixture, async () => 1n)
    expect(await firstLeaf(scan)).toBe(0n)

    fixture.state.portal = `0x${"bb".repeat(20)}`
    fixture.state.deposits.push({ block: 1_000n, index: 1n })
    expect(await leafOf(scan)).toBe(1n)
  })

  it("leaves the next scan to the floor after a scan without one", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    let floor: bigint | undefined
    const scan = scanner(fixture, async () => floor)
    expect(await scan()).toBeUndefined()

    floor = 1n
    expect(await firstLeaf(scan)).toBe(0n)
  })
})

type Deposit = {
  block: bigint
  index: bigint
  /** The oldest L2 tip that holds its nullifier: "finalized" means finalized and latest. */
  consumed?: "finalized" | "latest"
}

/**
 * One L1 and one L2 node over the same deposits. The node answers each nullifier lookup by its
 * position among the deposits the last log read served, so the test never derives a nullifier.
 */
function chain(deposits: Deposit[]) {
  const state = {
    head: HEAD,
    finalized: HEAD - 64n,
    /** Messages the L2 has inserted: a deposit is ready once its index is below this. */
    inserted: 1_000n,
    /** The oldest block the RPC still serves logs for. */
    prunedBelow: 0n,
    deposits,
    portal: `0x${"aa".repeat(20)}`,
    /** The blocks the log reads covered. */
    read: 0n,
  }
  let served: Deposit[] = []
  const l1 = {
    getBlockNumber: async () => state.head,
    getBlock: async () => ({ number: state.finalized }),
    getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (fromBlock < state.prunedBelow) throw new Error("archive request")
      state.read += toBlock - fromBlock + 1n
      served = state.deposits
        .filter((deposit) => deposit.block >= fromBlock && deposit.block <= toBlock)
        .sort((a, b) => Number(a.block - b.block))
      return served.map((deposit) => ({
        blockNumber: deposit.block,
        args: {
          amount: 10n + deposit.index,
          secretHash: SECRET_HASH,
          key: new Fr(deposit.index + 1n).toString(),
          index: deposit.index,
        },
      }))
    },
  }
  const node = {
    getNodeInfo: async () => ({
      l1ContractAddresses: { feeJuicePortalAddress: { toString: () => state.portal } },
    }),
    getProtocolContractAddresses: async () => ({ feeJuice: AztecAddress.fromBigIntUnsafe(5n) }),
    findLeavesIndexes: async (tag: string, _tree: unknown, leaves: unknown[]) =>
      leaves.map((_, i) => {
        const consumed = served[i]!.consumed
        return consumed === "finalized" || (consumed === "latest" && tag === "latest")
          ? { data: 0n }
          : undefined
      }),
    getL1ToL2MessageIndex: async (hash: Fr) => hash.toBigInt() - 1n,
    getBlockData: async () => ({
      header: { state: { l1ToL2MessageTree: { nextAvailableLeafIndex: state.inserted } } },
    }),
  }
  return { state, l1, node }
}

/** Scans that each start at the cursor the last one returned, as the refuel task's are. */
function scanner(fixture: ReturnType<typeof chain>, floor: () => Promise<bigint | undefined>) {
  const deposits = new FpcRefuelDeposits(fixture.l1 as never, fixture.node as never, floor)
  let cursor: RefuelCursor | undefined
  return async () => {
    const scan = await deposits.scan(FPC, async () => SECRET, cursor)
    cursor = scan.cursor ?? cursor
    return scan.deposit
  }
}

async function leafOf(scan: () => Promise<{ leafIndex: bigint } | undefined>) {
  return (await scan())?.leafIndex
}

/** The first deposit the scans find while they walk from the floor to the head. */
async function firstLeaf(scan: () => Promise<{ leafIndex: bigint } | undefined>) {
  for (let walked = 0n; walked <= HEAD; walked += SCAN_BLOCKS) {
    const leaf = await leafOf(scan)
    if (leaf !== undefined) return leaf
  }
  return undefined
}
