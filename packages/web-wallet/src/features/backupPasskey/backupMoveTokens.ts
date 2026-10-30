import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getFeeTokenBridgeTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getSavingsTuple } from "../savings/savingsGateway"
import { txAmountCap } from "../token/oxideToken"

/** A token the add moves, and the most one transfer of it moves. */
export interface MoveToken {
  token: string
  cap: bigint
}

/**
 * What a backup add moves to the new account: Main Account's token first, then Savings' shares
 * where the deployment has Savings. Each token's own portal caps its notes.
 */
export async function backupMoveTokens(): Promise<MoveToken[]> {
  const config = getConfig()
  const client = l1PublicClient(config)
  const [main, savings] = await Promise.all([
    getFeeTokenBridgeTuple(config),
    getSavingsTuple(config),
  ])
  return Promise.all(
    (savings ? [main, savings] : [main]).map(async (tuple) => ({
      token: requireTupleField(tuple, "l2Token"),
      cap: await txAmountCap(client, requireTupleField(tuple, "portal") as Address),
    })),
  )
}

/** The cap of `token`, one of `tokens`. */
export function moveCap(tokens: readonly MoveToken[], token: string): bigint {
  const found = tokens.find((t) => t.token.toLowerCase() === token.toLowerCase())
  if (!found) throw new Error(`the backup add does not move the token ${token}`)
  return found.cap
}
