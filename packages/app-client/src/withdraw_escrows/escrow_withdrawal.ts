import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { THREE_POOL_SWAP_MAX_SLIPPAGE_BPS } from '@obsidion/l1-contracts/deposit_tokens.js';
import { predictEscrowAddressLocally } from '@obsidion/l1-contracts/escrow.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { plainWithdrawalNetAmount } from '@obsidion/l1-contracts/plain_withdrawal_executor.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';

import type { Hex } from 'viem';

import { type L1OperationBroadcaster, broadcastL1Operation } from '../broadcaster_calls.js';
import { type WithdrawalExecutor, buildPlainWithdrawal } from '../executors/plain_withdrawal_executor.js';
import type { WithdrawOperation } from '@oxide/oxide-client/l2_operations.js';

export interface EscrowWithdrawalArgs {
  broadcaster: L1OperationBroadcaster;
  dai: EthAddress;
  from: AztecAddress;
  plainWithdrawalExecutor: WithdrawalExecutor;
  amount: bigint;
  withdrawalRelayerTip: bigint;
  proverTip: bigint;
  recoveryAccount: EthAddress;
  relayerTip: bigint;
  portal: EthAddress;
  nonce?: Hex;
  recoverySalt?: Fr;
}

export type EscrowWithdrawal<TEscrowArgs> = {
  escrow: EthAddress;
  escrowArgs: TEscrowArgs;
  nonce: Hex;
  recoverySalt: Fr;
  operation: WithdrawOperation;
  l1Operation: BroadcastL1Operation;
  broadcast: ContractFunctionInteraction;
};

type EscrowDeployment<TEscrowArgs> = {
  escrowArgs: TEscrowArgs;
  encodedArgs: Hex;
  deployCalldata: Hex;
};

export type EscrowFundingArgs = Pick<
  EscrowWithdrawalArgs,
  'amount' | 'withdrawalRelayerTip' | 'proverTip' | 'relayerTip' | 'plainWithdrawalExecutor'
>;

export function checkedEscrowFunding(args: EscrowFundingArgs): bigint {
  const netAmount = plainWithdrawalNetAmount(args.amount, args.proverTip, args.plainWithdrawalExecutor.fee);
  const funding = netAmount - args.withdrawalRelayerTip;
  if (args.relayerTip >= funding) {
    throw new Error(
      `relayerTip (${args.relayerTip}) must be below the escrow funding of ` +
        `amount - proverTip - withdrawalFee - withdrawalRelayerTip (${funding})`,
    );
  }
  return funding;
}

const DAI_TO_STABLECOIN_SCALE = 10n ** 12n;
const BPS_DENOMINATOR = 10_000n;

export function swappedAtPeg(args: EscrowFundingArgs): bigint {
  return (checkedEscrowFunding(args) - args.relayerTip) / DAI_TO_STABLECOIN_SCALE;
}

export function swappedAtFloor(args: EscrowFundingArgs): bigint {
  const afterTip = checkedEscrowFunding(args) - args.relayerTip;
  return (afterTip * (BPS_DENOMINATOR - THREE_POOL_SWAP_MAX_SLIPPAGE_BPS)) / BPS_DENOMINATOR / DAI_TO_STABLECOIN_SCALE;
}

export function buildEscrowWithdrawal<TEscrowArgs>(
  escrowFor: (escrow: { nonce: Hex; recoveryCommitment: Hex }) => EscrowDeployment<TEscrowArgs>,
  { args, factory }: { args: EscrowWithdrawalArgs; factory: EthAddress },
): EscrowWithdrawal<TEscrowArgs> {
  const { nonce = Fr.random().toString(), recoverySalt = Fr.random() } = args;

  checkedEscrowFunding(args);

  const recoveryCommitment = deriveRecoveryCommitment(recoverySalt, args.recoveryAccount).toString();
  const { escrowArgs, encodedArgs, deployCalldata } = escrowFor({ nonce, recoveryCommitment });
  const escrow = EthAddress.fromString(predictEscrowAddressLocally(factory.toString(), encodedArgs));

  const operation = buildPlainWithdrawal({
    from: args.from,
    executor: args.plainWithdrawalExecutor,
    recipient: escrow,
    relayerTip: args.withdrawalRelayerTip,
    amount: args.amount,
    proverTip: args.proverTip,
    finalizationRequestBroadcastParams: { broadcaster: args.broadcaster, portal: args.portal, payoutToken: args.dai },
  });
  const l1Operation: BroadcastL1Operation = {
    target: factory,
    payoutToken: args.dai,
    calldata: Buffer.from(deployCalldata.slice(2), 'hex'),
    condition: L1OperationCondition.balance(args.dai, escrow),
  };
  const broadcast = broadcastL1Operation(args.broadcaster, l1Operation);

  return { escrow, escrowArgs, nonce, recoverySalt, operation, l1Operation, broadcast };
}
