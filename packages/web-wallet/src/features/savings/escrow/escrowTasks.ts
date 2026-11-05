/**
 * The Sky escrow position's session work: the source, a replay that rebuilds this device's moves,
 * a settle pass while a move is open, and the vault price that values the shares.
 */
import {
  derived,
  isSavingsMovePending,
  needsVaultFigures,
  resource,
  task,
  within,
  type Milestones,
  type ReadonlyStore,
  type Resource,
  type SavingsSource,
  type Store,
  type Task,
  type Withdrawals,
} from "@obsidion/front-core"
import type { HoldingFigure, LegacyHolding } from "@obsidion/front-core/holdings"
import { MOVES_REPLAY_AFTER } from "@obsidion/front-core/moves"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import type { rescanWithdrawals } from "../../withdraw/withdrawGateway"
import type { escrowRescanToken } from "./escrowGateway"
import copy from "./escrow.copy"

const RETRY = { baseMs: 30_000, maxMs: 30_000 }
export const ESCROW_SETTLE_EVERY_MS = 30_000
export const ESCROW_PRICE_EVERY_MS = 60_000

type Ready = [ObsidionWallet, ObsidionAccount, TokenService, ContractService]
type Resources<T> = { [K in keyof T]: Resource<T[K]> }

/** The escrow source over the account and Main's token; null where the deployment lists no Sky escrow. */
export const escrowResource = (
  from: Resources<Ready>,
  open: (...ready: Ready) => Promise<SavingsSource | null>,
) =>
  resource("escrow", { from, backoff: RETRY }, (ready, { signal }) =>
    within(open(...ready), "escrow", { signal }),
  )

/**
 * Rebuilds the escrow moves this device has no record of from both tokens' burns, then settles
 * them, once per session; marks `escrowReplayed` either way.
 */
export function escrowReplay(
  needs: {
    wallet: Resource<ObsidionWallet>
    account: Resource<ObsidionAccount>
    token: Resource<TokenService>
    escrow: Resource<SavingsSource | null>
  },
  milestones: Pick<Milestones, "mark">,
  chain: { rescan: ReturnType<typeof rescanWithdrawals>; escrowToken: typeof escrowRescanToken },
): Task {
  return task("escrowReplay", {
    needs,
    after: MOVES_REPLAY_AFTER,
    every: "once",
    backoff: RETRY,
    async run({ wallet, account, token, escrow, signal }) {
      try {
        if (!escrow) return
        const rebuilt = Promise.all([
          chain.rescan(wallet, account, [{ tokenService: token }]),
          chain
            .escrowToken(wallet, account)
            .then((found) => (found ? chain.rescan(wallet, account, [found]) : [])),
        ])
        await within(rebuilt, "escrowReplay", { signal })
        await within(escrow.settle(), "escrow settle", { signal })
      } finally {
        if (!signal.aborted) milestones.mark("escrowReplayed")
      }
    },
  })
}

/** A move still owes a claim or its figures, or a rescan rebuilt a burn the store has not adopted. */
export async function escrowMovesOpen(
  source: Pick<SavingsSource, "moves">,
  withdrawals: Pick<Withdrawals, "ready" | "all">,
): Promise<boolean> {
  await Promise.all([source.moves.load(), withdrawals.ready])
  const burns = [...(await withdrawals.all())]
  const failed = new Set(burns.filter((b) => b.phase === "failed").map((b) => b.localId))
  const moves = source.moves.list()
  return (
    burns.some(
      (b) =>
        b.skyMove &&
        b.phase !== "failed" &&
        !moves.some((move) => move.withdrawalLocalId === b.localId),
    ) ||
    moves.some(
      (move) =>
        !failed.has(move.withdrawalLocalId) &&
        (isSavingsMovePending(move) || needsVaultFigures(move)),
    )
  )
}

/** Claims the open escrow moves' deposits and the price that values the shares. */
export function escrowTasks(
  escrow: Resource<SavingsSource | null>,
  withdrawals: Withdrawals,
  figure: Store<HoldingFigure | undefined>,
): Task[] {
  return [
    task("escrowSettle", {
      needs: { escrow },
      every: ESCROW_SETTLE_EVERY_MS,
      backoff: { baseMs: 5_000, maxMs: 60 * 60_000 },
      async run({ escrow }) {
        if (escrow && (await escrowMovesOpen(escrow, withdrawals))) await escrow.settle()
      },
    }),
    task("escrowPrice", {
      needs: { escrow },
      every: ESCROW_PRICE_EVERY_MS,
      backoff: RETRY,
      async run({ escrow }) {
        if (!escrow) return figure.set(undefined)
        const price = await escrow.readPrice()
        figure.set({
          sharePrice: price.sharePrice,
          shareDecimals: 18,
          asset: { symbol: "USDS", decimals: 18 },
          usdPerAsset: 10n ** 18n,
          ...(price.apy === undefined ? {} : { apy: price.apy }),
          readAt: price.readAt,
        })
      },
    }),
  ]
}

/** The escrow position as a legacy holding, once the source is built. */
export const escrowHolding = (
  escrow: Resource<SavingsSource | null>,
  figure: ReadonlyStore<HoldingFigure | undefined>,
): ReadonlyStore<readonly LegacyHolding[]> =>
  derived([escrow, figure], (state, figure): readonly LegacyHolding[] =>
    state.status === "ready" && state.value
      ? [
          {
            featureId: state.value.featureId,
            name: copy.name,
            l2Token: state.value.savings.l2Token,
            ...(figure ? { figure } : {}),
          },
        ]
      : [],
  )
