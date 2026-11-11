import {
  advancePeerCashOut,
  derived,
  derivePeerCashAccount,
  openPeerCash,
  peerCashPlatforms,
  task,
  type PeerCash,
  type PeerCashEstimate,
  type PeerCashOrder,
  type PeerCashPlatform,
  type PeerCashOuts,
  type Query,
  type QueryFactory,
  type Service,
  type Task,
} from "@obsidion/front-core"
import type { SipaKeys } from "../deposit/sipaRail"

const ORDER_POLL_MS = 15_000
const STEP_MS = 20_000
const STEP_HIDDEN_MS = 60_000

/** Peer Cash, opened on first use: the SDK loads only when a cash-out needs it. */
export function lazyPeerCash(ethereumRpcUrl: string): () => Promise<PeerCash> {
  let opening: Promise<PeerCash> | undefined
  return () => {
    opening ??= openPeerCash({ ethereumRpcUrl }).catch((e: unknown) => {
      opening = undefined
      throw e
    })
    return opening
  }
}

export type PeerCashPlatforms = Query<[], PeerCashPlatform[]>

/** The apps a cash-out can pay to, from Peer's capabilities. */
export const peerCashPlatformList = (
  query: QueryFactory,
  peerCash: () => Promise<PeerCash>,
): PeerCashPlatforms =>
  query<[], PeerCashPlatform[]>("peerCashPlatforms", {
    load: async () => peerCashPlatforms((await peerCash()).client.capabilities().platforms),
  })

export type PeerCashOrders = Query<[depositId: string], PeerCashOrder>

/** A Peer order, read again while the status shows, until it is delivered or returned. */
export const peerCashOrders = (
  query: QueryFactory,
  peerCash: () => Promise<PeerCash>,
): PeerCashOrders =>
  query<[string], PeerCashOrder>("peerCashOrder", {
    load: async (depositId) => (await peerCash()).client.order(depositId),
    poll: ORDER_POLL_MS,
    final: (order) => order.state === "delivered" || order.state === "returned",
  })

export type PeerCashEstimates = Query<[currency: string, amount: string], PeerCashEstimate>

/** Peer's oracle figure for selling `amount` USDC base units into `currency`: never a quote. */
export const peerCashEstimates = (
  query: QueryFactory,
  peerCash: () => Promise<PeerCash>,
): PeerCashEstimates =>
  query<[string, string], PeerCashEstimate>("peerCashEstimate", {
    load: async (currency, amount) =>
      (await peerCash()).client.estimate({
        currency: currency as PeerCashEstimate["currency"],
        amount: BigInt(amount),
      }),
    stale: ORDER_POLL_MS,
  })

/**
 * Takes each unlisted cash-out's next step: bridge the USDC its withdrawal landed, then list it on
 * Peer. Runs while one waits, and only in an open, signed-in wallet, which derives the accounts.
 */
export function peerCashOutsTask({
  keys,
  cashOuts,
  peerCash,
}: {
  keys: Service<SipaKeys>
  cashOuts: PeerCashOuts
  peerCash: () => Promise<PeerCash>
}): Task {
  return task("peerCashOuts", {
    needs: { keys },
    when: derived([cashOuts.unlisted], (unlisted) => unlisted.length > 0),
    every: STEP_MS,
    whenHidden: STEP_HIDDEN_MS,
    async run({ keys, signal }) {
      const cash = await peerCash()
      for (const cashOut of cashOuts.unlisted.get()) {
        if (signal.aborted) return
        const account = derivePeerCashAccount(keys.msk, cashOut.index)
        await advancePeerCashOut(cashOut, account, cash, cashOuts)
      }
    },
  })
}
