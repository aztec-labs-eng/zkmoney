import { parseUnits } from "viem"
import type { SavingsMoveRecord, SavingsPrice, SavingsSource } from "@obsidion/front-core"
import { getConfig } from "../../../src/config/env"
import { DEMO_COMPLETE_ADDRESS } from "../../../src/dev/demoFixtures"
import { isDemoMode } from "../../../src/dev/demoFlag"
import type { Session } from "../../../src/session/session"
import { field } from "./data"

const KEY = "ui-capture.savings-fixture"

/**
 * `?savingsFixture=1`: a funded Savings account over the demo wallet, latched for the session like
 * the demo scenario. A demo has no wallet to open Savings over, so it shows no Savings surface.
 */
export function savingsFixture(): boolean {
  if (!isDemoMode()) return false
  const requested = new URLSearchParams(location.search).get("savingsFixture")
  if (requested === "off") {
    sessionStorage.removeItem(KEY)
    return false
  }
  if (requested) sessionStorage.setItem(KEY, "1")
  return sessionStorage.getItem(KEY) === "1"
}

const DAY_MS = 86_400_000
/** What the two seeded moves put in and the shares they bought; the ledger replays them to the earnings line. */
const MOVES = [
  { localId: "capture-savings-1", daysAgo: 73, assets: "2500", shares: "2450", inboxIndex: "41" },
  { localId: "capture-savings-2", daysAgo: 12, assets: "400", shares: "390", inboxIndex: "57" },
]
const SAVINGS_TOKEN = field("5a")
const SHARES_HELD = parseUnits("2840", 18)
export const SAVINGS_APY = 0.045
const PRICE: Omit<SavingsPrice, "readAt"> = {
  sharePrice: parseUnits("1.0312", 18),
  apy: SAVINGS_APY,
}

function moveRecord(
  { localId, daysAgo, assets, shares, inboxIndex }: (typeof MOVES)[number],
  now: number,
): SavingsMoveRecord {
  const startTime = now - daysAgo * DAY_MS
  const at = startTime + 14 * 60_000
  const txHash = field(inboxIndex.padStart(2, "0")) as `0x${string}`
  return {
    direction: "in",
    withdrawalLocalId: localId,
    escrow: "0xe5c0000000000000000000000000000000000e5c",
    nonce: field("2e") as `0x${string}`,
    recipientCommitment: field("2f") as `0x${string}`,
    amount: parseUnits(assets, 18).toString(),
    value: parseUnits(assets, 18).toString(),
    net: parseUnits(assets, 18).toString(),
    deposit: {
      inboxIndex,
      amount: parseUnits(shares, 18).toString(),
      claimed: true,
      txHash,
      blockNumber: "4212",
      at,
    },
    vault: {
      txHash,
      assets: parseUnits(assets, 18).toString(),
      shares: parseUnits(shares, 18).toString(),
    },
    startTime,
    endTime: at + 6 * 60_000,
  }
}

const balance = () => ({
  scope: `${getConfig().network}:${DEMO_COMPLETE_ADDRESS}`,
  tokenAddress: SAVINGS_TOKEN,
})

/** Writes the moves and the shares they left, where the wallet's sync would. */
export async function seedSavings(session: Session): Promise<void> {
  const now = Date.now()
  for (const move of MOVES) await session.savingsMoves.put(moveRecord(move, now))
  const { scope, tokenAddress } = balance()
  await session.balanceStore?.write(scope, tokenAddress, SHARES_HELD)
}

/** The Savings source over the fixture: a fixed price, the real move store, no moves out of the browser. */
export function captureSavingsSource(moves: SavingsSource["moves"]): SavingsSource {
  const refuse = async () => {
    throw new Error("A Savings move is not captured")
  }
  return {
    moves,
    balance: balance(),
    readPrice: async () => ({ ...PRICE, readAt: Date.now() }),
    quote: refuse,
    move: refuse,
    settle: async () => {},
  }
}
