import * as actual from "../../../../wallet-features/src/flows/sipa/useDepositTokens"
import { INVEST_COIN, INVEST_ROW_COIN, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/sipa/useDepositTokens"

export const useDepositTokensRead: typeof actual.useDepositTokensRead = (session, intent) => {
  const read = actual.useDepositTokensRead(session, intent)
  if (!investFixture() || !read.tokens) return read
  return {
    ...read,
    tokens: { ...read.tokens, options: [...read.tokens.options, INVEST_ROW_COIN, INVEST_COIN] },
  }
}

export const useDepositTokens: typeof actual.useDepositTokens = (session, intent) =>
  useDepositTokensRead(session, intent).tokens
