import { MULTI_CALL_3_ADDRESS } from '@aztec-labs/ethereum/contracts';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import type { BroadcastL1Operation, L1OperationCondition } from './l1_operation_calldata.js';

import {
  type Address,
  type Hex,
  type PublicClient,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  multicall3Abi,
} from 'viem';

import { ISIPAFactoryAbi, SIPAAbi } from './artifacts.js';
import { type IntentSipaDeployArgs, encodeIntentDeploySIPA } from './intent_sipa.js';
import { type LegacySipaDeployArgs, encodeLegacySipaDeploy } from './legacy_sipa.js';
import { type SweepArgs, encodeSweep } from './sipa.js';
import { type SipaCloneArgs, encodeDeploySIPA } from './sipa_factory.js';

/** Canonical Multicall3 deployment; batches the deploy+sweep into one atomic L1 call. */
export const MULTICALL3_ADDRESS = MULTI_CALL_3_ADDRESS as Address;

/** One sub-call in an `aggregate3` batch. */
export interface Aggregate3Call {
  target: Address;
  /** When false, a reverting sub-call reverts the whole batch (the deploy+sweep is all-or-nothing). */
  allowFailure: boolean;
  callData: Hex;
}

/** Encode the `aggregate3(calls)` calldata for a Multicall3 batch. */
export function encodeAggregate3(calls: Aggregate3Call[]): Hex {
  return encodeFunctionData({ abi: multicall3Abi, functionName: 'aggregate3', args: [calls] });
}

/** Whether an address has contract code on chain, i.e. the SIPA has already been deployed. */
export async function isContractDeployed(publicClient: PublicClient, address: Address): Promise<boolean> {
  const code = await publicClient.getCode({ address });
  return code !== undefined && code !== '0x';
}

export interface BuildSipaSweepOperationParams {
  sipa: Address;
  /** `relayer` MUST be the operation executor: it is the address the sweep pays, and the executor forwards the payout. */
  sweepArgs: SweepArgs;
  /** The token the sweep pays the tip in; see `depositPayoutTokenFor`. */
  payoutToken: Address;
  condition: L1OperationCondition;
}

export interface BuildSipaDeployAndSweepOperationParams extends BuildSipaSweepOperationParams {
  /** The factory that deploys the SIPA. */
  sipaFactory: Address;
  deployArgs: SipaCloneArgs | LegacySipaDeployArgs | IntentSipaDeployArgs;
  multicall3?: Address;
}

/** Sweeps a SIPA that already has code, in one call. */
export function buildSipaSweepOperation(params: BuildSipaSweepOperationParams): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(params.sipa),
    payoutToken: EthAddress.fromString(params.payoutToken),
    calldata: Buffer.from(encodeSweep(params.sweepArgs).slice(2), 'hex'),
    condition: params.condition,
  };
}

/**
 * Deploys a SIPA and sweeps it in one L1 call, a Multicall3 batch. Use `buildSipaSweepOperation` for a SIPA that
 * already has code.
 */
export function buildSipaDeployAndSweepOperation(params: BuildSipaDeployAndSweepOperationParams): BroadcastL1Operation {
  const { deployArgs } = params;
  const deploy: Aggregate3Call = {
    target: params.sipaFactory,
    // We allow failure to prevent relayer grief attack where just deploying could prevent relayers from sweeping.
    allowFailure: true,
    callData:
      'recoveryAddress' in deployArgs
        ? encodeLegacySipaDeploy(deployArgs)
        : 'forwardingTable' in deployArgs
        ? encodeIntentDeploySIPA(deployArgs)
        : encodeDeploySIPA(deployArgs),
  };
  const sweep: Aggregate3Call = { target: params.sipa, allowFailure: false, callData: encodeSweep(params.sweepArgs) };
  return {
    target: EthAddress.fromString(params.multicall3 ?? MULTICALL3_ADDRESS),
    payoutToken: EthAddress.fromString(params.payoutToken),
    calldata: Buffer.from(encodeAggregate3([deploy, sweep]).slice(2), 'hex'),
    condition: params.condition,
  };
}

/** The `deploySIPA` call of a deploy-and-sweep batch: the factory it targets and the args that fix the SIPA address. */
export interface SipaDeployCall {
  factory: Address;
  args: SipaCloneArgs;
}

/** The SIPA and the token a broadcast sweep operation drains. */
export interface SipaSweepTarget {
  sipa: Address;
  token: Address;
  /** Present for a deploy-and-sweep batch, so a reader can predict the SIPA before it has code. */
  deploy?: SipaDeployCall;
}

/**
 * Decode the SIPA and the token of a sweep operation: `sweep(...)` on the SIPA, or a Multicall3 `aggregate3` batch that
 * holds it. Undefined for any other operation.
 */
export function decodeSipaSweepOperation(operation: BroadcastL1Operation): SipaSweepTarget | undefined {
  const target = getAddress(operation.target.toString());
  const data: Hex = `0x${operation.calldata.toString('hex')}`;
  const batch = decodeAggregate3(data);
  if (batch === undefined) {
    return decodeSweepCall(target, data);
  }
  const sweep = batch
    .map(call => decodeSweepCall(getAddress(call.target), call.callData))
    .find(call => call !== undefined);
  const deploy = batch
    .map(call => decodeDeployCall(getAddress(call.target), call.callData))
    .find(call => call !== undefined);
  return sweep === undefined || deploy === undefined ? sweep : { ...sweep, deploy };
}

function decodeDeployCall(factory: Address, data: Hex): SipaDeployCall | undefined {
  try {
    const decoded = decodeFunctionData({ abi: ISIPAFactoryAbi, data });
    if (decoded.functionName === 'deploySIPA') {
      const [intentHash, recoveryCommitment, resweepable] = decoded.args;
      return { factory, args: { intentHash, recoveryCommitment, resweepable } };
    }
  } catch {
    /* not a deploy call */
  }
  return undefined;
}

function decodeAggregate3(data: Hex): Aggregate3Call[] | undefined {
  try {
    const decoded = decodeFunctionData({ abi: multicall3Abi, data });
    return decoded.functionName === 'aggregate3' ? [...decoded.args[0]] : undefined;
  } catch {
    return undefined;
  }
}

function decodeSweepCall(target: Address, data: Hex): SipaSweepTarget | undefined {
  try {
    const sweep = decodeFunctionData({ abi: SIPAAbi, data });
    if (sweep.functionName === 'sweep') {
      return { sipa: target, token: getAddress(sweep.args[0]) };
    }
  } catch {
    /* not a sweep call */
  }
  return undefined;
}
