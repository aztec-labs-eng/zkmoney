// An account's Savings moves: front-core's moves Tasks and the page's part of their ports. The page
// sends no move yet, and has no L1 wallet for a move's own Ethereum transaction.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import {
  moveWords,
  replayMoves,
  settleMoves,
  type Milestones,
  type MovePorts,
  type MovesDeps,
  type MovesPlatform,
  type Service,
  type Task,
} from "@obsidion/front-core"
import type { Address, PublicClient } from "viem"

/** The Tasks the engine runs for an account's Savings, given how it wakes one. */
export type SavingsTasks = (wake: (task: Task) => void) => Task[]

/** What only a move's send reads. The page sends none yet, so nothing reaches it. */
export const sendsNoMove = (what: string) => (): never => {
  throw new WalletError("invariant", `the page sends no move yet: ${what}`)
}

/** A move's L1 step: the person's own Ethereum transaction, which the web wallet sends. */
const noL1Wallet = async (what: string): Promise<never> => {
  throw new WalletError("move.l1WalletNeeded", what)
}

/**
 * The page's part of the moves ports: the signed-in key, the L1 it reads, the account a move's
 * recovery opens to, and front-core's words. A recovery's signature and every L1 send refuse, as do
 * the send's own parts: its sponsor, its limit and its summary line.
 */
export function pagePlatform(page: {
  secret: Fr
  l1: PublicClient
  recoveryAccount: Address
}): MovesPlatform<never> {
  return {
    secretKey: async () => page.secret,
    l1: () => page.l1,
    recoverer: async () => ({
      account: page.recoveryAccount,
      secret: page.secret,
      signAccount: () => noL1Wallet("a recovery's signature"),
    }),
    l1Exit: (title) => noL1Wallet(title),
    sponsoring: sendsNoMove("its sponsor"),
    assertWithinLimit: sendsNoMove("its limit"),
    copy: { ...moveWords, summary: sendsNoMove("its summary") },
  }
}

/**
 * Settles the account's open moves, and once per sign-in rebuilds the moves another device made,
 * after the first balance and the deposits' replay.
 */
export function moveTasks(
  deps: MovesDeps & {
    ports: Service<MovePorts>
    milestones: Pick<Milestones, "mark">
    refreshBalance: () => Promise<void>
  },
): Task[] {
  const settle = settleMoves(deps)
  return [settle, replayMoves({ ...deps, settle })]
}
