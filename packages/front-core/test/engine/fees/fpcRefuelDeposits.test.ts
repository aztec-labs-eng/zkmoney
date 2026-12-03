// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { FEE_MULTIPLIER } from "@obsidion/core/constants"
import { claimFpcRefuelMaxFee } from "@obsidion/sdk"
import type { FpcRefuelCursor } from "../../../src/engine/fees/fpcRefuelCursors"
import { FpcRefuelDeposits, SCAN_BLOCKS } from "../../../src/engine/fees/fpcRefuelDeposits"

const FPC = { address: AztecAddress.fromBigIntUnsafe(0xfcn), artifact: {} as never }
const SECRET = new Fr(7n)
const SECRET_HASH = (await computeSecretHash(SECRET)).toString()
/** The fee-per-gas the FPC's config sponsors at. */
const FEES = new GasFees(10n ** 15n, 10n ** 15n)
/** The least a deposit holds to pay for its claim at the FPC's own fee-per-gas. */
const MIN_AMOUNT = claimFpcRefuelMaxFee(FEES)
/** The L2 base fee, and the fee an unsponsored tx declares at it. */
const BASE_FEE = 10n ** 12n
const MARKET_FEE = BASE_FEE * BigInt(FEE_MULTIPLIER)
/** The least a deposit holds to pay for its claim at the market fee. */
const WORTH_AMOUNT = claimFpcRefuelMaxFee(new GasFees(MARKET_FEE, MARKET_FEE))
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

  it("starts each scan at the block after the last one the scan before it read", async () => {
    const fixture = chain([{ block: 1n + SCAN_BLOCKS, index: 0n }])
    expect(await firstLeaf(scanner(fixture, async () => 1n))).toBe(0n)
  })

  it("fails a scan whose floor read fails", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    const outage = new Error("manifest down")
    let down = true
    const scan = scanner(fixture, async () => {
      if (down) throw outage
      return 1n
    })
    await expect(scan()).rejects.toBe(outage)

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

  it.each([
    ["isn't a skim deposit", { secretHash: new Fr(8n).toString() }],
    ["can't pay the market fee and is older than WAIT_BLOCKS", { amount: WORTH_AMOUNT - 1n }],
  ])("passes over a deposit that %s, so it doesn't hold the scans", async (_, deposit) => {
    const fixture = chain([
      { block: OLD_BLOCK, index: 0n, ...deposit },
      { block: OLD_BLOCK + SCAN_BLOCKS, index: 1n },
    ])
    expect(await firstLeaf(scanner(fixture, async () => 1n))).toBe(1n)
  })

  it("claims past a recent deposit the base fee prices out, and claims that one when the fee falls", async () => {
    const pricedOut: Deposit = { block: HEAD - 1_000n, index: 0n, amount: WORTH_AMOUNT }
    const later: Deposit = { block: HEAD - 500n, index: 1n }
    const fixture = chain([pricedOut, later])
    fixture.state.baseFee = BASE_FEE * 10n
    const scan = scanner(fixture, async () => 1n)
    expect(await firstLeaf(scan)).toBe(1n)

    later.consumed = "finalized"
    fixture.state.baseFee = BASE_FEE
    expect(await leafOf(scan)).toBe(0n)
  })

  it("stops waiting for a deposit after WAIT_BLOCKS, and reaches the deposits after it", async () => {
    const fixture = chain([{ block: HEAD - 1_000n, index: 0n, amount: 1n }])
    const scan = scanner(fixture, async () => 1n)
    expect(await firstLeaf(scan)).toBeUndefined()

    fixture.state.head += 2n * SCAN_BLOCKS
    fixture.state.finalized += 2n * SCAN_BLOCKS
    fixture.state.deposits.push({ block: fixture.state.head - 10n, index: 1n })
    expect(await firstLeaf(scan)).toBe(1n)
  })

  it("claims a deposit that pays the market fee but not the FPC's, at no more than it holds", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n, amount: WORTH_AMOUNT }])
    const deposit = await firstDeposit(scanner(fixture, async () => 1n))
    expect(deposit?.maxFeesPerGas.feePerL2Gas).toBeGreaterThanOrEqual(MARKET_FEE)
    expect(claimFpcRefuelMaxFee(deposit!.maxFeesPerGas)).toBeLessThanOrEqual(WORTH_AMOUNT)
  })

  it("claims a deposit that pays the FPC's fee-per-gas at that fee, whatever the base fee", async () => {
    const fixture = chain([{ block: OLD_BLOCK, index: 0n }])
    fixture.state.baseFee = FEES.feePerL2Gas * 10n
    const deposit = await firstDeposit(scanner(fixture, async () => 1n))
    expect(deposit?.maxFeesPerGas).toEqual(FEES)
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
  /** The oldest L2 tip that holds its claim: "finalized" means finalized and latest. */
  consumed?: "finalized" | "latest"
  /** By default, enough to pay for its claim at the FPC's fee-per-gas. */
  amount?: bigint
  /** By default, the FPC's claim secret's: a skim deposit. */
  secretHash?: string
}

/**
 * One L1 and one L2 node over the same deposits, and the FPC's claims. A claim's nullifier is
 * stubbed as its message hash, the deposit's key, so the node finds a claim by that key.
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
    /** The L2 base fee; the DA one is zero. */
    baseFee: BASE_FEE,
  }
  const keyOf = (deposit: Deposit) => new Fr(deposit.index + 1n)
  const l1 = {
    getBlockNumber: async () => state.head,
    getBlock: async () => ({ number: state.finalized }),
    getContractEvents: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (fromBlock < state.prunedBelow) throw new Error("archive request")
      state.read += toBlock - fromBlock + 1n
      return state.deposits
        .filter((deposit) => deposit.block >= fromBlock && deposit.block <= toBlock)
        .sort((a, b) => Number(a.block - b.block))
        .map((deposit) => ({
          blockNumber: deposit.block,
          args: {
            amount: deposit.amount ?? MIN_AMOUNT + deposit.index,
            secretHash: deposit.secretHash ?? SECRET_HASH,
            key: keyOf(deposit).toString(),
            index: deposit.index,
          },
        }))
    },
  }
  const node = {
    getNodeInfo: async () => ({
      l1ContractAddresses: { feeJuicePortalAddress: { toString: () => state.portal } },
    }),
    findLeavesIndexes: async (tag: string, _tree: unknown, leaves: Fr[]) =>
      leaves.map((leaf) => {
        const consumed = state.deposits.find((deposit) => keyOf(deposit).equals(leaf))?.consumed
        return consumed === "finalized" || (consumed === "latest" && tag === "latest")
          ? { data: 0n }
          : undefined
      }),
    getL1ToL2MessageIndex: async (hash: Fr) => hash.toBigInt() - 1n,
    getBlockData: async () => ({
      header: {
        state: { l1ToL2MessageTree: { nextAvailableLeafIndex: state.inserted } },
        globalVariables: { gasFees: new GasFees(0n, state.baseFee) },
      },
    }),
    getCurrentMinFees: async () => new GasFees(0n, state.baseFee),
  }
  const claims = {
    refuelConfig: async () => ({ claimSecret: SECRET, maxFeesPerGas: FEES }),
    claimNullifiers: async (_secret: Fr, messageHashes: readonly Fr[]) => [...messageHashes],
  }
  return { state, l1, node, claims }
}

/** Scans that each start at the cursor the last one returned, as the refuel task's are. */
function scanner(fixture: ReturnType<typeof chain>, floor: () => Promise<bigint | undefined>) {
  const deposits = new FpcRefuelDeposits(
    fixture.l1 as never,
    fixture.node as never,
    fixture.claims,
    { scanFloor: floor },
  )
  let cursor: FpcRefuelCursor | undefined
  return async () => {
    const scan = await deposits.scan(FPC, cursor)
    cursor = scan.cursor ?? cursor
    return scan.deposit
  }
}

async function leafOf(scan: () => Promise<{ leafIndex: bigint } | undefined>) {
  return (await scan())?.leafIndex
}

/** The first deposit the scans find while they walk from the floor to the head. */
async function firstDeposit<T>(scan: () => Promise<T | undefined>) {
  for (let walked = 0n; walked <= HEAD; walked += SCAN_BLOCKS) {
    const deposit = await scan()
    if (deposit !== undefined) return deposit
  }
  return undefined
}

async function firstLeaf(scan: () => Promise<{ leafIndex: bigint } | undefined>) {
  return (await firstDeposit(scan))?.leafIndex
}
