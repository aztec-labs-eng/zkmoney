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
  keccak256,
  multicall3Abi,
} from 'viem';

import { DepositSubsidyAbi, ISIPAFactoryAbi, SIPAAbi } from './artifacts.js';
import {
  type IntentSipaDeployArgs,
  type SipaIntent,
  encodeIntentDeployAndSweepForSubsidy,
  encodeIntentDeploySIPA,
} from './intent_sipa.js';
import { type LegacySipaDeployArgs, encodeLegacySipaDeploy } from './legacy_sipa.js';
import { type SweepArgs, encodeDeployAndSweepForSubsidy, encodeSweep, encodeSweepForSubsidy } from './sipa.js';
import { type SipaCloneArgs, encodeDeploySIPA } from './sipa_factory.js';

export const MULTICALL3_ADDRESS = MULTI_CALL_3_ADDRESS as Address;

export interface Aggregate3Call {
  target: Address;
  allowFailure: boolean;
  callData: Hex;
}

export function encodeAggregate3(calls: Aggregate3Call[]): Hex {
  return encodeFunctionData({ abi: multicall3Abi, functionName: 'aggregate3', args: [calls] });
}

export async function isContractDeployed(publicClient: PublicClient, address: Address): Promise<boolean> {
  const code = await publicClient.getCode({ address });
  return code !== undefined && code !== '0x';
}

export interface BuildSipaSweepOperationParams {
  sipa: Address;
  sweepArgs: SweepArgs;
  depositSubsidy?: Address;
  payoutToken: Address;
  condition: L1OperationCondition;
}

export interface BuildSipaDeployAndSweepOperationParams extends BuildSipaSweepOperationParams {
  sipaFactory: Address;
  deployArgs: SipaCloneArgs | LegacySipaDeployArgs | IntentSipaDeploy;
  multicall3?: Address;
}

export type IntentSipaDeploy = IntentSipaDeployArgs & { intent: SipaIntent };

function sweepCall(params: BuildSipaSweepOperationParams): Aggregate3Call {
  if (!params.depositSubsidy) {
    return { target: params.sipa, allowFailure: false, callData: encodeSweep(params.sweepArgs) };
  }
  const callData = encodeSweepForSubsidy(params.sipa, params.sweepArgs);
  return { target: params.depositSubsidy, allowFailure: false, callData };
}

export function buildSipaSweepOperation(params: BuildSipaSweepOperationParams): BroadcastL1Operation {
  const sweep = sweepCall(params);
  return {
    target: EthAddress.fromString(sweep.target),
    payoutToken: EthAddress.fromString(params.payoutToken),
    calldata: Buffer.from(sweep.callData.slice(2), 'hex'),
    condition: params.condition,
  };
}

export function buildSipaDeployAndSweepOperation(params: BuildSipaDeployAndSweepOperationParams): BroadcastL1Operation {
  const { deployArgs } = params;
  if (params.depositSubsidy && !('recoveryAddress' in deployArgs)) {
    const callData =
      'forwardingTable' in deployArgs
        ? encodeIntentDeployAndSweepForSubsidy(deployArgs, params.sweepArgs)
        : encodeDeployAndSweepForSubsidy(
            {
              sipaFactory: params.sipaFactory,
              recoveryCommitment: deployArgs.recoveryCommitment,
              resweepable: deployArgs.resweepable,
            },
            params.sweepArgs,
          );
    return {
      target: EthAddress.fromString(params.depositSubsidy),
      payoutToken: EthAddress.fromString(params.payoutToken),
      calldata: Buffer.from(callData.slice(2), 'hex'),
      condition: params.condition,
    };
  }
  const deploy: Aggregate3Call = {
    target: params.sipaFactory,
    allowFailure: true,
    callData:
      'recoveryAddress' in deployArgs
        ? encodeLegacySipaDeploy(deployArgs)
        : 'forwardingTable' in deployArgs
        ? encodeIntentDeploySIPA(deployArgs)
        : encodeDeploySIPA(deployArgs),
  };
  return {
    target: EthAddress.fromString(params.multicall3 ?? MULTICALL3_ADDRESS),
    payoutToken: EthAddress.fromString(params.payoutToken),
    calldata: Buffer.from(encodeAggregate3([deploy, sweepCall(params)]).slice(2), 'hex'),
    condition: params.condition,
  };
}

export interface SipaDeployCall {
  factory: Address;
  args: SipaCloneArgs;
}

export interface SipaSweepTarget {
  sipa: Address;
  token: Address;
  deploy?: SipaDeployCall;
}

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

export interface SubsidizedDeployAndSweep {
  depositSubsidy: Address;
  sipaFactory: Address;
  token: Address;
  intentHash: Hex;
  recoveryCommitment: Hex;
  resweepable: boolean;
}

export function decodeSubsidizedDeployAndSweep(operation: BroadcastL1Operation): SubsidizedDeployAndSweep | undefined {
  const data: Hex = `0x${operation.calldata.toString('hex')}`;
  const depositSubsidy = getAddress(operation.target.toString());
  try {
    const decoded = decodeFunctionData({ abi: DepositSubsidyAbi, data });
    if (decoded.functionName === 'deployAndSweepForSubsidy') {
      const [sipaFactory, recoveryCommitment, resweepable, token, , intentData] = decoded.args;
      return {
        depositSubsidy,
        sipaFactory: getAddress(sipaFactory),
        token: getAddress(token),
        intentHash: keccak256(intentData),
        recoveryCommitment,
        resweepable,
      };
    }
  } catch {
  }
  return undefined;
}

function decodeDeployCall(factory: Address, data: Hex): SipaDeployCall | undefined {
  try {
    const decoded = decodeFunctionData({ abi: ISIPAFactoryAbi, data });
    if (decoded.functionName === 'deploySIPA') {
      const [intentHash, recoveryCommitment, resweepable] = decoded.args;
      return { factory, args: { intentHash, recoveryCommitment, resweepable } };
    }
  } catch {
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
    const subsidy = decodeFunctionData({ abi: DepositSubsidyAbi, data });
    if (subsidy.functionName === 'sweepForSubsidy') {
      return { sipa: getAddress(subsidy.args[0]), token: getAddress(subsidy.args[1]) };
    }
  } catch {
  }
  try {
    const sweep = decodeFunctionData({ abi: SIPAAbi, data });
    if (sweep.functionName === 'sweep') {
      return { sipa: target, token: getAddress(sweep.args[0]) };
    }
  } catch {
  }
  return undefined;
}
