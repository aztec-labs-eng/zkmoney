/**
 * The calls that publish a SIPA and its sweeps in one sponsored L2 tx: Broadcaster broadcasts, or relay requests on
 * a deployment whose manifest entry carries a `relay` section. Both start with the token's `SIPA` event, which the
 * wallet reads to tell that a broadcast landed.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildSipaSweepBroadcasts,
  buildSipaSweepRelays,
  isRelaySubscribed,
  MAX_SPONSORED_CALLS,
  type ObsidionWallet,
  type SipaSweepParams,
  type SipaSweepRoute,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { ChainReads } from "../../oxide/chainReads"
import { WalletError } from "../errors"
import { requireTupleField } from "../registration/registrationFacts"
import type { SipaRelayRequest } from "./sipaDeposits"
import { sipaSweepTipRecipient } from "./sipaSweepRoutes"

type Notifier = Parameters<typeof buildSipaSweepBroadcasts>[0]
type Broadcaster = Parameters<typeof buildSipaSweepBroadcasts>[1]

/** A SIPA's publication: its calls, and the relay requests they make on a relay deployment. */
export interface SipaSweepPublication {
  interactions: ContractFunctionInteraction[]
  relayRequests?: SipaRelayRequest[]
}

/**
 * The first `room` of `routes`: the route of `first`'s token, then the others in their order, which is the order of
 * the forwarding table's rows.
 */
export function sweepRoutesThatFit(
  routes: readonly SipaSweepRoute[],
  first: string,
  room: number,
): SipaSweepRoute[] {
  const isFirst = (route: SipaSweepRoute) => route.token.toLowerCase() === first.toLowerCase()
  return [...routes.filter(isFirst), ...routes.filter((route) => !isFirst(route))].slice(
    0,
    Math.max(room, 0),
  )
}

/**
 * Publish `sweep` on `tuple`'s deployment. A relay deployment never broadcasts: its Broadcaster may have no relayer.
 * There `payer`'s allowance on the sponsor pays, so the tx needs `payer`'s keys, and the sweep tip goes to the fee
 * beneficiary. `riding` counts the other calls of the same tx. A sponsored tx carries `MAX_SPONSORED_CALLS`, and a
 * relay request takes one call each with `subscribe` before a payer's first, so a publication over the limit throws
 * `deposit.broadcastTooLarge` before anything is proven.
 *
 * With `fit`, a relay publication names only the sweeps the tx has room for, the sweep of `fit.first` before the
 * others. A token it leaves out is not swept from the address until a later publication names it.
 */
export async function sipaSweepPublication(
  page: { chain: Pick<ChainFacts, "sipaDeploymentTable"> & Pick<ChainReads, "sponsoredRelay"> },
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
  args: {
    notifier: Notifier
    /** The deployment's Broadcaster. Not asked for on a relay deployment. */
    broadcaster: () => Promise<Broadcaster>
    payer: AztecAddress
    sweep: SipaSweepParams
    /** The SIPA's factory, when it is an earlier set's. */
    sipaFactory?: string
    riding?: number
    /** Cuts the sweeps of a relay publication to its room. `first` is the token whose sweep is kept first. */
    fit?: { first: string }
  },
): Promise<SipaSweepPublication> {
  const { sweep } = args
  if (!tuple.relay) {
    return {
      interactions: buildSipaSweepBroadcasts(args.notifier, await args.broadcaster(), {
        ...sweep,
        operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      }),
    }
  }
  // A legacy SIPA is deployed through Multicall3, which no sponsor pays for.
  if ("recoveryAddress" in sweep.deployArgs && !sweep.deployed) {
    throw new WalletError("deposit.sweepUnsponsored", "a legacy SIPA without code")
  }
  const [relay, tipRecipient] = await Promise.all([
    page.chain.sponsoredRelay(wallet, tuple.relay, args.payer),
    sipaSweepTipRecipient(page, tuple, sweep.deployArgs, args.sipaFactory),
  ])
  const riding = args.riding ?? 0
  let routes = sweep.routes
  if (args.fit) {
    // The `SIPA` event takes one call, and `subscribe` one more before the payer's first relay.
    const subscribed = await isRelaySubscribed(relay.sponsor, relay.user)
    const room = MAX_SPONSORED_CALLS - riding - (subscribed ? 1 : 2)
    routes = sweepRoutesThatFit(routes, args.fit.first, room)
    if (!routes.length) {
      throw new WalletError(
        "deposit.broadcastTooLarge",
        `no room for a sweep beside ${riding} calls`,
      )
    }
  }
  const { interactions, requests } = await buildSipaSweepRelays(
    args.notifier,
    { ...relay, tipRecipient },
    { ...sweep, routes },
  )
  const calls = interactions.length + riding
  if (calls > MAX_SPONSORED_CALLS) {
    throw new WalletError("deposit.broadcastTooLarge", `${calls} calls`)
  }
  return {
    interactions,
    relayRequests: requests.map(({ id, quote }) => ({ id, deadline: Number(quote.deadline) })),
  }
}
