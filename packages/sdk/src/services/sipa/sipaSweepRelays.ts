/**
 * The relays that sweep a SIPA on L1, for the sponsored batch that sends its `SIPA` event.
 *
 * A factory with `deployAndSweep` takes one relay per token, in any order, whether the SIPA has
 * code or not. A factory without it is swept through Multicall3: a SIPA without code takes one
 * batch that deploys it and sweeps one token, and its other tokens wait for that batch to run,
 * since a second batch could not deploy it again.
 */
import { DEPLOY_AND_SWEEP_SELECTOR } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  buildSipaSweepCall,
  type SipaFactoryDeployArgs,
} from "@obsidion/l1-contracts/sipa_sweep_call.js"
import type { Address, Hex } from "viem"

import { claimFpcRelayLeaf } from "../../feePaymentMethod/claimFpc/relayCall.js"
import type { ClaimFpcPolicy } from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import type { PlannedRelay } from "../../relay/sponsoredRelays.js"

/** One token's sweep, as its gas limit depends on it. */
export interface SipaSweepShape {
  token: Address
  /** Whether the SIPA has code. */
  deployed: boolean
  /** Whether the sweep is the factory's `deployAndSweep`, and not a Multicall3 batch. */
  deployAndSweep: boolean
}

export interface SipaSweepParams {
  sipa: Address
  /** Whether the SIPA has code. */
  deployed: boolean
  /** The factory that deploys the SIPA. */
  sipaFactory: Address
  deployArgs: SipaFactoryDeployArgs
  intentData: Hex
  proofs: Hex
  /** The address a forwarding row's sweep tip goes to: the fee jar. */
  feeJar: Address
  /** The tokens the SIPA holds, each once. */
  tokens: readonly Address[]
  /** The measured gas limit of one token's sweep. */
  gasLimit(sweep: SipaSweepShape): bigint
  /** The relays the batch has room for. */
  maxRelays: number
}

export interface SipaSweepPlan {
  relays: PlannedRelay[]
  /** The tokens the relays sweep. A token left out waits for the SIPA's next publish. */
  tokens: Address[]
}

/** Whether `policy` relays `sipaFactory`'s `deployAndSweep`: its ClaimFPC lists only a factory that has it. */
export function sweepsThroughFactory(policy: ClaimFpcPolicy, sipaFactory: Address): boolean {
  return (
    claimFpcRelayLeaf(policy, sipaFactory, Number(BigInt(DEPLOY_AND_SWEEP_SELECTOR))) !== undefined
  )
}

/** The relays that sweep `params.tokens` on the rail of `policy`. */
export function planSipaSweeps(policy: ClaimFpcPolicy, params: SipaSweepParams): SipaSweepPlan {
  const { deployed } = params
  const deployAndSweep = sweepsThroughFactory(policy, params.sipaFactory)
  const room = deployAndSweep || deployed ? params.maxRelays : Math.min(params.maxRelays, 1)
  const tokens = params.tokens.slice(0, room)
  return {
    tokens,
    relays: tokens.map((token) => ({
      call: buildSipaSweepCall({
        sipa: params.sipa,
        deployed,
        sipaFactory: params.sipaFactory,
        deployAndSweep,
        deployArgs: params.deployArgs,
        sweepArgs: {
          token,
          relayer: params.feeJar,
          intentData: params.intentData,
          proofs: params.proofs,
        },
      }),
      gasLimit: params.gasLimit({ token, deployed, deployAndSweep }),
    })),
  }
}
