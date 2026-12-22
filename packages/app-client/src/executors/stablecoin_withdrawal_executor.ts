import { type AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';

import { StablecoinWithdrawalExecutorAbi } from '@obsidion/l1-contracts/artifacts.js';
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from '@obsidion/l1-contracts/deposit_tokens.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import {
  StablecoinWithdrawalRoute,
  assertStablecoinWithdrawalTip,
  encodeStablecoinWithdrawalPayload,
  stablecoinWithdrawalNetAmount,
} from '@obsidion/l1-contracts/stablecoin_withdrawal_executor.js';

import type { Hex, PublicClient } from 'viem';

import type { WithdrawOperation } from '@oxide/oxide-client/l2_operations.js';
import { type FinalizationRequestBroadcastParams, finalizationRequestCallFor } from '../withdrawal_finalization_request.js';
import type { WithdrawalExecutor } from './plain_withdrawal_executor.js';

export function readStablecoinWithdrawalFee(
  client: Pick<PublicClient, 'readContract'>,
  executor: EthAddress,
): Promise<bigint> {
  return client.readContract({
    address: executor.toString(),
    abi: StablecoinWithdrawalExecutorAbi,
    functionName: 'FEE',
  });
}

export async function readStablecoinWithdrawalExecutor(
  client: Pick<PublicClient, 'readContract'>,
  executor: EthAddress,
  subsidy: EthAddress,
): Promise<StablecoinWithdrawalExecutor> {
  const [fee, asset] = await Promise.all([
    readStablecoinWithdrawalFee(client, executor),
    client.readContract({ address: executor.toString(), abi: StablecoinWithdrawalExecutorAbi, functionName: 'ASSET' }),
  ]);
  return { address: executor, fee, asset: EthAddress.fromString(asset), subsidy };
}

export interface StablecoinWithdrawalExecutor extends WithdrawalExecutor {
  asset: EthAddress;
  subsidy: EthAddress;
}

export const STABLECOIN_OUTPUT_TOKENS = [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT] as const;

const STABLECOIN_ROUTES: readonly [EthAddress, StablecoinWithdrawalRoute][] = [
  [MAINNET_DAI, StablecoinWithdrawalRoute.DAI],
  [MAINNET_USDC, StablecoinWithdrawalRoute.USDC],
  [MAINNET_USDT, StablecoinWithdrawalRoute.USDT],
];

export function stablecoinWithdrawalRoute(
  executor: Pick<StablecoinWithdrawalExecutor, 'asset'>,
  outputToken: EthAddress | undefined,
  daiForGas: bigint,
): StablecoinWithdrawalRoute {
  const route =
    outputToken === undefined
      ? StablecoinWithdrawalRoute.DAI
      : STABLECOIN_ROUTES.find(([token]) => token.equals(outputToken))?.[1];
  if (route === undefined) {
    throw new Error(`The stablecoin withdrawal executor pays only DAI, USDC or USDT, not ${outputToken}`);
  }
  if ((outputToken !== undefined || daiForGas > 0n) && !executor.asset.equals(MAINNET_DAI)) {
    throw new Error(
      `Only an executor that pays mainnet DAI swaps to an output token or to ETH, not one that pays ${executor.asset}`,
    );
  }
  return route;
}

export const MAX_DAI_FOR_GAS = 50n * 10n ** 18n;

export interface StablecoinWithdrawalArgs {
  from: AztecAddress;
  executor: StablecoinWithdrawalExecutor;
  recipient: EthAddress;
  relayerTip: bigint;
  amount: bigint;
  proverTip: bigint;
  outputToken?: EthAddress;
  minOut?: bigint;
  daiForGas?: bigint;
  recoveryAccount: EthAddress;
  recoverySalt?: Fr;
  finalizationRequestBroadcastParams?: FinalizationRequestBroadcastParams;
  recoveryMemo?: Buffer;
  authwitNonce?: Fr;
}

export interface StablecoinWithdrawal {
  operation: WithdrawOperation;
  recoverySalt: Fr;
}

export function buildStablecoinWithdrawal(args: StablecoinWithdrawalArgs): StablecoinWithdrawal {
  const minOut = args.minOut ?? 0n;
  const daiForGas = args.daiForGas ?? 0n;
  assertStablecoinWithdrawalTip(args.amount, args.proverTip, args.relayerTip, args.executor.fee);
  const { outputToken } = args;
  const route = stablecoinWithdrawalRoute(args.executor, outputToken, daiForGas);
  if (route === StablecoinWithdrawalRoute.DAI) {
    if (minOut !== 0n) {
      throw new Error('The executor pays DAI as is and does not read minOut, so a DAI payout takes no minOut');
    }
  } else if (minOut <= 0n) {
    throw new Error('A zero minOut leaves the swap with no price protection');
  }
  if (daiForGas > MAX_DAI_FOR_GAS) {
    throw new Error(`daiForGas ${daiForGas} is above the executor maximum of ${MAX_DAI_FOR_GAS}`);
  }
  const netAmount = stablecoinWithdrawalNetAmount(args.amount, args.proverTip, args.executor.fee);
  if (args.relayerTip + daiForGas > netAmount) {
    throw new Error(
      `Relayer tip ${args.relayerTip} and daiForGas ${daiForGas} exceed the amount after the fee ${netAmount}`,
    );
  }
  if (route !== StablecoinWithdrawalRoute.DAI && args.relayerTip + daiForGas === netAmount) {
    throw new Error(
      `Relayer tip ${args.relayerTip} and daiForGas ${daiForGas} leave no DAI to swap to ${outputToken}, so the swap cannot reach minOut`,
    );
  }
  if (args.recoveryAccount.isZero()) {
    throw new Error('A zero recoveryAccount cannot sign recover, so stuck funds would be lost');
  }
  const recoverySalt = args.recoverySalt ?? Fr.random();
  const userPayload = encodeStablecoinWithdrawalPayload({
    route,
    recipient: args.recipient,
    daiForGas,
    minOut,
    recoveryCommitment: deriveRecoveryCommitment(recoverySalt, args.recoveryAccount).toString() as Hex,
    relayerTip: args.relayerTip,
  });
  const operation: WithdrawOperation = {
    kind: 'withdraw',
    from: args.from,
    executor: args.executor.address,
    userPayload,
    amount: args.amount,
    proverTip: args.proverTip,
    buildFinalizationRequestCall:
      args.finalizationRequestBroadcastParams &&
      finalizationRequestCallFor({ ...args.finalizationRequestBroadcastParams, target: args.executor.subsidy }),
    recoveryMemo: args.recoveryMemo,
    authwitNonce: args.authwitNonce,
  };
  return { operation, recoverySalt };
}
