import { MULTI_CALL_3_ADDRESS } from "@aztec-labs/ethereum/contracts"

import { type Address, type Hex, type PublicClient, encodeFunctionData, multicall3Abi } from "viem"

import { type IntentSipaDeployArgs, encodeIntentDeploySIPA } from "./intent_sipa.js"
import type { L1Call } from "./l1_call.js"
import { type LegacySipaDeployArgs, encodeLegacySipaDeploy } from "./legacy_sipa.js"
import { type SweepArgs, encodeSweep } from "./sipa.js"
import { type SipaCloneArgs, encodeDeployAndSweep, encodeDeploySIPA } from "./sipa_factory.js"

/** The canonical Multicall3 deployment. */
export const MULTICALL3_ADDRESS = MULTI_CALL_3_ADDRESS as Address

/** One sub-call in an `aggregate3` batch. */
export interface Aggregate3Call {
  target: Address
  /** When false, a reverting sub-call reverts the whole batch. */
  allowFailure: boolean
  callData: Hex
}

/** Encode the `aggregate3(calls)` calldata for a Multicall3 batch. */
export function encodeAggregate3(calls: Aggregate3Call[]): Hex {
  return encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] })
}

/** Whether an address has contract code on chain, i.e. the SIPA has already been deployed. */
export async function isContractDeployed(
  publicClient: PublicClient,
  address: Address,
): Promise<boolean> {
  const code = await publicClient.getCode({ address })
  return code !== undefined && code !== "0x"
}

/**
 * The args that deploy a SIPA through its factory: a factory per SIPA type, the intent factory, or
 * the legacy one.
 */
export type SipaFactoryDeployArgs = SipaCloneArgs | LegacySipaDeployArgs | IntentSipaDeployArgs

export interface SipaSweepCallParams {
  sipa: Address
  /** Whether the SIPA has code. */
  deployed: boolean
  /** The factory that deploys the SIPA. */
  sipaFactory: Address
  /** Whether `sipaFactory` has `deployAndSweep`. */
  deployAndSweep: boolean
  deployArgs: SipaFactoryDeployArgs
  /** `relayer` is the address the row's sweep tip goes to. */
  sweepArgs: SweepArgs
  multicall3?: Address
}

const isCloneArgs = (args: SipaFactoryDeployArgs): args is SipaCloneArgs =>
  !("recoveryAddress" in args) && !("forwardingTable" in args)

/**
 * The one L1 call that sweeps a token from a SIPA, deploying the SIPA first when it has no code. A
 * factory with `deployAndSweep` does both itself. Any other factory goes through a Multicall3
 * batch, in which neither call may fail: a batch that cannot deploy reverts, so it is never run as
 * a sweep of an address without code. A SIPA with code takes the sweep alone, because a deploy to a
 * taken address fails.
 */
export function buildSipaSweepCall(params: SipaSweepCallParams): L1Call {
  const { deployArgs, sweepArgs } = params
  if (params.deployAndSweep) {
    if (!isCloneArgs(deployArgs)) {
      throw new Error(
        `Factory ${params.sipaFactory} has deployAndSweep, but SIPA ${params.sipa} is not one of its clones`,
      )
    }
    return {
      to: params.sipaFactory,
      data: encodeDeployAndSweep({
        recoveryCommitment: deployArgs.recoveryCommitment,
        resweepable: deployArgs.resweepable,
        ...sweepArgs,
      }),
    }
  }
  const sweep: Aggregate3Call = {
    target: params.sipa,
    allowFailure: false,
    callData: encodeSweep(sweepArgs),
  }
  const deploy: Aggregate3Call = {
    target: params.sipaFactory,
    allowFailure: false,
    callData:
      "recoveryAddress" in deployArgs
        ? encodeLegacySipaDeploy(deployArgs)
        : "forwardingTable" in deployArgs
        ? encodeIntentDeploySIPA(deployArgs)
        : encodeDeploySIPA(deployArgs),
  }
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeAggregate3(params.deployed ? [sweep] : [deploy, sweep]),
  }
}
