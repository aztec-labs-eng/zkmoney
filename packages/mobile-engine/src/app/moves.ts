// An account's Savings moves: front-core's moves Tasks and the page's part of their ports. A move's
// burn rides the account's ClaimFPC rail, as a withdrawal's does, and one out of Savings connects
// its token's co-signer from the token's fleet. The page has no L1 wallet for a move's own Ethereum
// transaction.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import {
  checkProtocolCeiling,
  memoryStore,
  movesPorts,
  moveSummary,
  moveWords,
  replayMoves,
  savingsLookup,
  settleMoves,
  shareRescanTokens,
  keyedService,
  type ChainFacts,
  type ChainReads,
  type FleetSignerConnector,
  type Milestones,
  type MovePorts,
  type MovesDeps,
  type MovesPage,
  type MovesPlatform,
  type Service,
  type Task,
  type TransferScan,
  type WithdrawKit,
  withdrawalLimitProblem,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import { openWithdrawals, type WithdrawalsDeps } from "./withdrawals"

/** The Tasks the engine runs for an account's Savings, given how it wakes one. */
export type SavingsTasks = (wake: (task: Task) => void) => Task[]

/**
 * Each Savings token's co-signer, as the web wallet's page chain connects it: its deployment's
 * fleet, sealing to the domain of the portal its immutables name. One signer per fleet and portal;
 * a `FleetSigner` re-pins itself when its enclave goes, so it has no dispose.
 */
export function tokenCoSigners(
  chain: Pick<ChainFacts, "bridgeOfToken" | "tokenImmutablesOf">,
  connect: FleetSignerConnector,
): MovesPage["chain"]["teeSignerOfToken"] {
  const signers = keyedService(
    "fleetSigner",
    { retry: "manual" },
    ([fleet, portal]: [string, Hex]) => connect(fleet, portal),
  )
  return async (token) => {
    const [bridge, { portal }] = await Promise.all([
      chain.bridgeOfToken(token).read(),
      chain.tokenImmutablesOf(token).read(),
    ])
    return signers(bridge.enclaveUrl, portal.toString() as Hex).ready()
  }
}

/** A move's L1 step: the person's own Ethereum transaction, which the web wallet sends. */
const noL1Wallet = async (what: string): Promise<never> => {
  throw new WalletError("move.l1WalletNeeded", what)
}

/** What the moves ports read beyond `accountMoves`' page and the rescan's sighting. */
type PortsSession<Watch> = Omit<Parameters<typeof movesPorts<Watch>>[0], "page" | "sighted"> & {
  page: Omit<Parameters<typeof movesPorts<Watch>>[0]["page"], keyof MovesPage>
}

/**
 * The account's withdrawals and moves ports over one sighting, as the web wallet's Session wires
 * them. The withdrawal rescan reads each Sky holding's share token beside Main's, so a fresh device
 * rebuilds a move out's withdrawal, and tells the ports of a burn whose memo names a vault move,
 * which binds the vault's rail so the replay rebuilds the move.
 */
export function accountMoves(page: MovesPage) {
  const sighted = memoryStore(false)
  return {
    withdrawals: (deps: Omit<WithdrawalsDeps, "shares" | "onSighted">) =>
      openWithdrawals({
        ...deps,
        shares: (account) => shareRescanTokens(page, account),
        onSighted: () => sighted.set(true),
      }),
    ports: <Watch>(session: PortsSession<Watch>) =>
      movesPorts({ ...session, page: { ...page, ...session.page }, sighted: sighted.readonly }),
  }
}

/**
 * The page's part of the moves ports: the signed-in key, the L1 it reads, the account a move's
 * recovery opens to, the account's ClaimFPC rail, the burn's limits and front-core's words. A
 * recovery's signature and every L1 send refuse.
 */
export function pagePlatform(page: {
  secret: Fr
  l1: PublicClient
  recoveryAccount: Address
  /** The sponsor of the account's batches, and what a mined one notes: its withdrawals' too. */
  sponsorship: Pick<WithdrawKit, "sponsor" | "sponsorMined">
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
    sponsoring: () => page.sponsorship,
    assertWithinLimit(direction, amount, cap) {
      // The web wallet's: Main's withdrawal limits on a move in, the portal's cap on a move's shares.
      const over =
        direction === "in"
          ? withdrawalLimitProblem(amount, cap) !== undefined
          : checkProtocolCeiling(amount, cap) === "over"
      if (over) throw new WalletError("move.overNetworkLimit", `${amount} over ${cap}`)
    },
    copy: { ...moveWords, summary: moveSummary },
  }
}

/**
 * The account's Savings Tasks. After the first balance, the lookup has each pass of the transfer scan
 * read the share token of every holding the deployment has. The moves' Tasks settle the account's
 * open moves, and once per sign-in rebuild the moves another device made, after the first balance
 * and the deposits' replay.
 */
export function openSavingsTasks(
  deps: MovesDeps & {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    holdings: Pick<ChainReads["holdings"], "read">
    shareToken(l2Token: string): Promise<TokenService>
    scan: Pick<TransferScan, "alsoRead" | "refreshBalance">
    milestones: Pick<Milestones, "mark">
    ports(wake: (task: Task) => void): Service<MovePorts>
  },
): SavingsTasks {
  return (wake) => {
    const lookup = savingsLookup({
      wallet: deps.wallet,
      account: deps.account,
      scan: deps.scan,
      lookup: async () => {
        const { holdings } = await deps.holdings.read()
        const tokens = new Set(holdings.map((h) => h.held.l2Token.toLowerCase()))
        return [...tokens].map((l2Token) => async () => ({
          tokenService: await deps.shareToken(l2Token),
        }))
      },
    })
    const ports = deps.ports(wake)
    const settle = settleMoves({ ...deps, ports, refreshBalance: () => deps.scan.refreshBalance() })
    return [lookup, settle, replayMoves({ ...deps, ports, settle })]
  }
}
