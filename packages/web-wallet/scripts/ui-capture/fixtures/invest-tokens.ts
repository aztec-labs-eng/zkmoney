import * as actual from "../../../../wallet-features/src/flows/sipa/useDepositTokens"
import { INVEST_COIN, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/sipa/useDepositTokens"

/** The deposit table under the invest fixture also takes ether, which lands in Investments. */
export const useDepositTokensRead: typeof actual.useDepositTokensRead = (session, intent) => {
  const read = actual.useDepositTokensRead(session, intent)
  if (!investFixture() || !read.tokens) return read
  return { ...read, tokens: { ...read.tokens, options: [...read.tokens.options, INVEST_COIN] } }
}

export const useDepositTokens: typeof actual.useDepositTokens = (session, intent) =>
  useDepositTokensRead(session, intent).tokens
