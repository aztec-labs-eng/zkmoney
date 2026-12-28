import * as actual from "../../../../wallet-features/src/flows/deposit/useInvestCoins"
import {
  selectBridgeInvested,
  selectInvestCoins,
} from "../../../../wallet-features/src/flows/deposit/investDeposit"
import { investFixture, investLine } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/deposit/useInvestCoins"

/** Add money's investing coins over the fixture's line, which no deployment reads here. */
export const useInvestCoins: typeof actual.useInvestCoins = (
  session,
  tokens,
  offered,
  settling,
) => {
  const read = actual.useInvestCoins(session, tokens, offered, settling)
  const kind = investFixture()
  return kind ? selectInvestCoins(investLine(kind).lines, tokens, offered, settling) : read
}

const READS = ["pending", "failed"] as const

/**
 * The fixture's investing assets count as read, unless `?investRead=pending|failed` holds them in
 * that state, as a slow or failed read of the deployment would.
 */
export const useBridgeInvested: typeof actual.useBridgeInvested = (session, coins, settling) => {
  const read = actual.useBridgeInvested(session, coins, settling)
  if (!investFixture()) return read
  const held = new URLSearchParams(location.search).get("investRead")
  const status = READS.find((r) => r === held) ?? "ready"
  return selectBridgeInvested(coins, status, settling)
}
