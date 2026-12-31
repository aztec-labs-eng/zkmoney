import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import type { Address, Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import type { MoveDirection } from "../../../src/oxide/holdings/conversion.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  readSkyEscrowMove,
  readVaultMove,
  readVaultMoveBurns,
  recoverVaultMoveBurns,
} from "../../../src/oxide/holdings/moveBurns.js"
import { buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  EXECUTOR,
  HELD_PORTAL,
  MAIN_PORTAL,
  fakeChain,
  vaultHolding,
} from "./holdingFixtures.js"

const NONCE = `0x${"aa".repeat(32)}` as Hex
const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: NONCE } })

/** The recovery data of a real move's burn, as `recoverWithdrawals` returns it. */
async function burnOf(
  conversion: "None" | "DaiUsds",
  direction: MoveDirection,
  memo: Buffer = MEMO,
) {
  const chain = conversion === "None" ? fakeChain(DAI) : fakeChain()
  const route = await readHoldingRoute(chain, HOLDING_ADAPTERS, vaultHolding(conversion))
  const { operation } = buildMove(route, {
    direction,
    minOut: 7n,
    conversionMinOut: 9n,
    recipientCommitment: COMMITMENT,
    from: AztecAddress.fromNumberUnsafe(2),
    amount: 1_000n,
    proverTip: 1n,
    relayerTip: 2n,
    recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` as Address },
    recoveryMemo: memo,
  })
  return {
    finalizationData: {
      executor: operation.executor,
      amount: operation.amount,
      proverTip: operation.proverTip,
      userPayload: operation.userPayload,
    },
    memo: operation.recoveryMemo!,
  } as unknown as Parameters<typeof readVaultMove>[0]
}

describe("readVaultMove", () => {
  it.each([
    ["None", "in", HELD_PORTAL],
    ["None", "out", MAIN_PORTAL],
    ["DaiUsds", "in", HELD_PORTAL],
    ["DaiUsds", "out", MAIN_PORTAL],
  ] as const)(
    "reads a %s move %s's nonce and the deposit its route makes",
    async (conversion, direction, destination) => {
      expect(readVaultMove(await burnOf(conversion, direction), [EXECUTOR])).toEqual({
        amount: 1_000n,
        nonce: NONCE,
        destination,
        recipientCommitment: COMMITMENT,
      })
    },
  )

  it("reads nothing of a burn to another executor or without a vault move memo", async () => {
    const burn = await burnOf("DaiUsds", "in")
    expect(readVaultMove(burn, [`0x${"e2".repeat(20)}` as Address])).toBeUndefined()
    expect(readVaultMove({ ...burn, memo: Buffer.alloc(0) }, [EXECUTOR])).toBeUndefined()
  })

  it("reads nothing of a vault move memo over a route that is no move's", async () => {
    const burn = await burnOf("DaiUsds", "in")
    const userPayload = encodePlainWithdrawalPayload({
      recipient: EthAddress.fromNumber(0xa1),
      relayerTip: 2n,
    })
    const plain = { ...burn, finalizationData: { ...burn.finalizationData, userPayload } }
    expect(readVaultMove(plain, [EXECUTOR])).toBeUndefined()
  })
})

const ESCROW = "0x00000000000000000000000000000000000000E5" as Address

/** The memo older builds wrote for a Sky move on an escrow, entry by entry, as their burns carry it. */
const SKY_MEMO = Buffer.from(
  [
    "01",
    "090100",
    `0314${"fa".repeat(20)}`,
    `0a20${COMMITMENT.slice(2)}`,
    `0420${"0b".repeat(32)}`,
    "050164",
    `0620${NONCE.slice(2)}`,
  ].join(""),
  "hex",
)

/** The recovery data of an older build's Sky burn, which paid `ESCROW`, with `memo`. */
const skyBurn = (memo = SKY_MEMO) =>
  ({
    finalizationData: {
      executor: EthAddress.fromNumber(0xe1),
      amount: 1_000n,
      proverTip: 0n,
      userPayload: encodePlainWithdrawalPayload({
        recipient: EthAddress.fromString(ESCROW),
        relayerTip: 2n,
      }),
    },
    memo,
  } as unknown as Parameters<typeof readVaultMove>[0])

describe("readSkyEscrowMove", () => {
  it("reads an older build's Sky burn: its nonce, its commitment and the escrow it paid", () => {
    expect(readSkyEscrowMove(skyBurn())).toEqual({
      amount: 1_000n,
      nonce: NONCE,
      recipientCommitment: COMMITMENT,
      skyEscrow: ESCROW,
    })
  })

  it("reads nothing of a burn whose memo names no Sky move, or one cut short", async () => {
    expect(readSkyEscrowMove(await burnOf("DaiUsds", "in"))).toBeUndefined()
    const swap = Buffer.concat([Buffer.from("01010100", "hex"), SKY_MEMO.subarray(4)])
    for (const memo of [Buffer.alloc(0), swap, SKY_MEMO.subarray(0, -1)])
      expect(readSkyEscrowMove(skyBurn(memo))).toBeUndefined()
  })
})

describe("readVaultMoveBurns", () => {
  const TX = TxHash.fromField(new Fr(7n))
  const PENDING = TxHash.fromField(new Fr(8n))
  const UNINDEXED = TxHash.fromField(new Fr(9n))

  it("returns each move with its withdrawal id, and reads later what the node has not indexed", async () => {
    const burn = await burnOf("DaiUsds", "out")
    const withdrawal = (txHash: TxHash) => ({ ...burn, txHash, messageHash: new Fr(1n) })
    const recovered = {
      withdrawals: [withdrawal(TX), withdrawal(PENDING)],
      failures: [{ txHash: UNINDEXED, reason: "no effect" }],
    } as unknown as Parameters<typeof readVaultMoveBurns>[0]
    const node = {
      getTxEffect: async () => undefined,
      getTxReceipt: async (tx: TxHash) => (tx.equals(TX) ? { blockNumber: 3 } : {}),
    } as unknown as Parameters<typeof readVaultMoveBurns>[1]["node"]

    expect(await readVaultMoveBurns(recovered, { node, executors: [EXECUTOR] })).toEqual({
      burns: [
        {
          amount: 1_000n,
          nonce: NONCE,
          destination: MAIN_PORTAL,
          recipientCommitment: COMMITMENT,
          txHash: TX.toString(),
          blockNumber: 3,
          withdrawalId: computeWithdrawalId(TX, new Fr(1n)).toString(),
        },
      ],
      unread: [UNINDEXED.toString(), PENDING.toString()],
    })
  })

  it("returns an older build's Sky burn, which paid no executor", async () => {
    const recovered = {
      withdrawals: [{ ...skyBurn(), txHash: TX, messageHash: new Fr(1n) }],
      failures: [],
    } as unknown as Parameters<typeof readVaultMoveBurns>[0]
    const node = {
      getTxReceipt: async () => ({ blockNumber: 3 }),
    } as unknown as Parameters<typeof readVaultMoveBurns>[1]["node"]
    expect(await readVaultMoveBurns(recovered, { node, executors: [EXECUTOR] })).toMatchObject({
      burns: [{ nonce: NONCE, skyEscrow: ESCROW, blockNumber: 3 }],
      unread: [],
    })
  })
})

describe("recoverVaultMoveBurns", () => {
  it("reads a token's burns up to the tip, once the PXE stores its immutables", async () => {
    const TIP = 50
    const burn = TxHash.fromField(new Fr(7n))
    let stored = false
    const token = {
      getTokenContract: async () => {
        await new Promise((resolve) => setTimeout(resolve))
        stored = true
      },
    }
    const wallet = {
      node: { getBlockNumber: async () => TIP, getTxEffect: async () => undefined },
      getPrivateEvents: async (_event: unknown, filter: { fromBlock: number; toBlock: number }) => {
        if (!stored) throw new Error("the token's immutables are not stored")
        const reached = filter.fromBlock <= TIP && TIP < filter.toBlock
        return reached ? [{ event: { fields: [] }, metadata: { txHash: burn } }] : []
      },
    }
    const recovered = await recoverVaultMoveBurns({
      wallet,
      token,
      portal: {},
      owner: AztecAddress.fromNumberUnsafe(1),
      executors: [EXECUTOR],
    } as unknown as Parameters<typeof recoverVaultMoveBurns>[0])
    expect(recovered).toEqual({ burns: [], unread: [burn.toString()] })
  })
})
