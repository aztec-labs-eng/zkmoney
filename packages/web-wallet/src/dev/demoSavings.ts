/**
 * Dev-only Savings for `?demo=savings`: a fixed position and a few settled moves, so the Savings
 * account renders with no sUSDS deployment. Moving funds is refused.
 */
import { BalanceStorage } from "@obsidion/front-core"
import type {
  SavingsMoveRecord,
  SavingsPrice,
  SavingsSource,
  WithdrawalRecord,
} from "@obsidion/front-core"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import { getSavingsMoveStore } from "../features/savings/savingsMoveStore"
import { getWithdrawalStore } from "../features/withdraw/withdrawGateway"

const DAI = 10n ** 18n
const DAY = 86_400_000
const SHARE_PRICE = (1_045n * DAI) / 1_000n
const SHARES = (650n * DAI * DAI) / SHARE_PRICE + 4n * DAI
const BALANCE = { scope: "demo:savings", tokenAddress: "demo-susds" }
const ZERO = `0x${"0".repeat(64)}` as const

function settledMove(
  id: string,
  direction: "in" | "out",
  dai: bigint,
  at: number,
): SavingsMoveRecord {
  const shares = (dai * DAI) / SHARE_PRICE
  return {
    direction,
    withdrawalLocalId: id,
    escrow: `0x${"5".repeat(40)}`,
    nonce: ZERO,
    recipientCommitment: ZERO,
    amount: (direction === "in" ? dai : shares).toString(),
    deposit: {
      inboxIndex: "0",
      amount: (direction === "in" ? shares : dai).toString(),
      claimed: true,
      at,
    },
    vault: { txHash: ZERO, assets: dai.toString(), shares: shares.toString() },
    startTime: at - 10 * 60_000,
    endTime: at,
    value: dai.toString(),
    net: dai.toString(),
  }
}

function demoMoves(now: number): SavingsMoveRecord[] {
  return [
    settledMove("demo-savings-1", "in", 500n * DAI, now - 21 * DAY),
    settledMove("demo-savings-2", "in", 250n * DAI, now - 9 * DAY),
    settledMove("demo-savings-3", "out", 100n * DAI, now - 2 * DAY),
  ]
}

/** Each move's burn, which Main's feed shows the move from. */
function burnOf(move: SavingsMoveRecord): WithdrawalRecord {
  return {
    localId: move.withdrawalLocalId,
    recipient: move.escrow,
    amount: formatUnits(BigInt(move.amount), 18),
    rawAmount: move.amount,
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    recipientProvenance: "saved-recipient",
    phase: "done",
    startTime: move.startTime,
    skyMove: {
      direction: move.direction,
      factory: move.escrow,
      recipientCommitment: ZERO,
      recoveryCommitment: ZERO,
      relayerTip: "0",
      nonce: ZERO,
      value: move.value,
    },
  }
}

export async function seedDemoSavings(now: number): Promise<void> {
  await BalanceStorage.get().updateBalance(BALANCE.scope, BALANCE.tokenAddress, SHARES)
  const moves = getSavingsMoveStore()
  const burns = getWithdrawalStore()
  for (const move of demoMoves(now)) {
    await moves.put(move)
    await burns.create(burnOf(move))
  }
}

export function demoSavingsSource(): SavingsSource {
  const refuse = () => Promise.reject(new Error("Moving funds is disabled in demo mode"))
  return {
    moves: getSavingsMoveStore(),
    balance: BALANCE,
    readPrice: async (): Promise<SavingsPrice> => ({
      sharePrice: SHARE_PRICE,
      apy: 0.0475,
      readAt: Date.now(),
    }),
    quote: refuse,
    move: refuse,
    settle: async () => {},
  }
}
