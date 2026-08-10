/**
 * Unit tests for the FPC funding trigger helpers (fpcTopUp.ts) over mocked node / L1 clients:
 * the threshold read, the oldest-first (never newest-first) portal-deposit selection with its
 * constant-secret filter and leaf-index cursor, and the sponsored `claim_fee_juice` call/tx
 * building against the real compiled ClaimFPC artifact.
 */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Address, Hex, PublicClient } from "viem"
import { getHardcodedArtifact } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  buildFpcTopUpCall,
  buildFpcTopUpTx,
  claimFeeJuiceSelector,
  findPendingFeeJuiceDeposit,
  isFpcBalanceLow,
} from "../../src/feePaymentMethod/fpcTopUp.js"
import { claimFpcSponsoredFee } from "../../src/feePaymentMethod/claimFpcBatchGas.js"

const FPC = AztecAddress.fromBigIntUnsafe(0x1234n)
const PORTAL = "0x00000000000000000000000000000000000000aa" as Address

/** oxide's PORTAL_CONSTANT_SECRET_HASH (= compute_secret_hash([0])) as the log's bytes32. */
const CONSTANT_SECRET_HASH: Hex =
  "0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250"
const OTHER_SECRET_HASH: Hex = "0x2222222222222222222222222222222222222222222222222222222222222222"

function nodeWithBalance(balance: bigint): AztecNode {
  return {
    getPublicStorageAt: vi.fn().mockResolvedValue(new Fr(balance)),
  } as unknown as AztecNode
}

interface FakeLog {
  args: { to: Hex; amount: bigint; secretHash: Hex; key: Hex; index: bigint }
}

const depositLog = (
  index: bigint,
  amount: bigint,
  secretHash: Hex = CONSTANT_SECRET_HASH,
): FakeLog => ({
  args: { to: FPC.toString() as Hex, amount, secretHash, key: "0x00", index },
})

/** One-chunk chain (head under the chunk size) serving `logs` block-ascending. */
function l1Client(logs: FakeLog[], head = 5_000n): PublicClient {
  return {
    getBlockNumber: vi.fn().mockResolvedValue(head),
    getLogs: vi.fn().mockResolvedValue(logs),
  } as unknown as PublicClient
}

describe("isFpcBalanceLow", () => {
  it("compares the FPC's Fee Juice balance against the threshold", async () => {
    expect(await isFpcBalanceLow(nodeWithBalance(5n), FPC, 10n)).toBe(true)
    expect(await isFpcBalanceLow(nodeWithBalance(10n), FPC, 10n)).toBe(false)
  })
})

describe("findPendingFeeJuiceDeposit", () => {
  it("returns the OLDEST matching deposit, not the newest", async () => {
    const client = l1Client([depositLog(7n, 100n), depositLog(9n, 200n)])
    expect(await findPendingFeeJuiceDeposit(client, PORTAL, FPC)).toEqual({
      amount: 100n,
      leafIndex: 7n,
    })
  })

  it("skips deposits not made with the constant claim secret", async () => {
    const client = l1Client([depositLog(7n, 100n, OTHER_SECRET_HASH), depositLog(9n, 200n)])
    expect(await findPendingFeeJuiceDeposit(client, PORTAL, FPC)).toEqual({
      amount: 200n,
      leafIndex: 9n,
    })
  })

  it("honors the afterLeafIndex cursor (strictly greater)", async () => {
    const client = l1Client([depositLog(7n, 100n), depositLog(9n, 200n)])
    expect(await findPendingFeeJuiceDeposit(client, PORTAL, FPC, { afterLeafIndex: 7n })).toEqual({
      amount: 200n,
      leafIndex: 9n,
    })
    expect(
      await findPendingFeeJuiceDeposit(client, PORTAL, FPC, { afterLeafIndex: 9n }),
    ).toBeUndefined()
  })

  it("returns undefined when the scanned window has no deposit", async () => {
    expect(await findPendingFeeJuiceDeposit(l1Client([]), PORTAL, FPC)).toBeUndefined()
  })

  it("prefers a match from an older chunk over one nearer the head", async () => {
    // Head 20000: the backward scan queries [11001..20000] then [2001..11000] then [0..2000].
    const newer = depositLog(9n, 200n)
    const older = depositLog(3n, 100n)
    const getLogs = vi.fn().mockImplementation(({ fromBlock }: { fromBlock: bigint }) => {
      if (fromBlock === 11_001n) return Promise.resolve([newer])
      if (fromBlock === 2_001n) return Promise.resolve([older])
      return Promise.resolve([])
    })
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(20_000n),
      getLogs,
    } as unknown as PublicClient
    expect(await findPendingFeeJuiceDeposit(client, PORTAL, FPC)).toEqual({
      amount: 100n,
      leafIndex: 3n,
    })
    expect(getLogs).toHaveBeenCalledTimes(3)
  })

  it("scans forward from an anchor and stops at the first non-empty chunk", async () => {
    const getLogs = vi.fn().mockImplementation(({ fromBlock }: { fromBlock: bigint }) => {
      return Promise.resolve(fromBlock === 100n ? [depositLog(3n, 100n)] : [])
    })
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(20_000n),
      getLogs,
    } as unknown as PublicClient
    expect(await findPendingFeeJuiceDeposit(client, PORTAL, FPC, { fromBlock: 100n })).toEqual({
      amount: 100n,
      leafIndex: 3n,
    })
    expect(getLogs).toHaveBeenCalledTimes(1)
  })
})

describe("buildFpcTopUpCall / buildFpcTopUpTx", () => {
  it("builds the claim_fee_juice call against the compiled ClaimFPC artifact", async () => {
    const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
    const call = await buildFpcTopUpCall({
      fpcAddress: FPC,
      fpcArtifact,
      amount: 123n,
      messageLeafIndex: 42n,
    })
    expect(call.name).toBe("claim_fee_juice")
    expect(call.to.equals(FPC)).toBe(true)
    // u128 amount + Field leaf index.
    expect(call.args).toHaveLength(2)
    expect(call.args[0]!.toBigInt()).toBe(123n)
    expect(call.args[1]!.toBigInt()).toBe(42n)
    expect((await claimFeeJuiceSelector(fpcArtifact)).isZero()).toBe(false)
  })

  it("wraps the call in a sponsor payload with the call's declared gas", async () => {
    const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
    const user = AztecAddress.fromBigIntUnsafe(0x99n)
    const { payload, fee } = await buildFpcTopUpTx({
      fpcAddress: FPC,
      fpcArtifact,
      user,
      amount: 123n,
      messageLeafIndex: 42n,
    })
    expect(payload.calls).toHaveLength(1)
    expect(payload.calls[0]!.name).toBe("sponsor")
    expect(fee).toEqual(claimFpcSponsoredFee([{ name: "claim_fee_juice" }]))
  })
})
