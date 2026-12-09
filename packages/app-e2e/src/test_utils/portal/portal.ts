// zk.money's half of the portal handle: the periphery of a test portal, and the withdrawals and refunds that pay through
// its executors, on top of oxide's bridge portal (`@oxide/end-to-end`). Each one keeps the signature it has on oxide
// c6806ecc. Oxide's own withdrawals and refunds pay the recipient as its own executor.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { Portal as BridgePortal } from '@oxide/end-to-end/dest/src/test_utils/portal/portal.js';
import type { ExecutorCall } from '@oxide/l1-contracts';
import type * as l2Ops from '@oxide/oxide-client/l2_operations.js';

import {
  type WithdrawalExecutor,
  buildPlainWithdrawal,
} from '@obsidion/app-client/executors/plain_withdrawal_executor.js';
import {
  type StablecoinWithdrawalExecutor,
  buildStablecoinWithdrawal,
} from '@obsidion/app-client/executors/stablecoin_withdrawal_executor.js';
import {
  type FinalizationRequestBroadcastParams,
  finalizationRequestOf,
} from '@obsidion/app-client/withdrawal_finalization_request.js';
import type { BroadcasterContract } from '@obsidion/contracts';
import type { BroadcastL1Operation } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { buildPlainExecutorCall } from '@obsidion/l1-contracts/plain_withdrawal_executor.js';

import type { AppRollupRoot } from '../rollup/rollup_setup.js';

/** The contracts that zk.money deploys next to each test portal. */
export interface PortalPeriphery {
  depositSubsidyAddress: EthAddress;
  withdrawalSubsidyAddress: EthAddress;
  plainWithdrawalExecutor: WithdrawalExecutor;
  /** Deployed next to `plainWithdrawalExecutor`, with the same fee and its own withdrawal subsidy, as each bridge deploys it. */
  stablecoinWithdrawalExecutor: StablecoinWithdrawalExecutor;
  /** The executor a relayer sends withdrawals through. */
  operationExecutorAddress: EthAddress;
}

/** The relayer tip of a refund, which the plain withdrawal executor pays. */
interface RefundTip {
  processorTip?: bigint;
  tipRecipient?: EthAddress;
}

/** A withdrawal of a {@link Portal.submit} tx, with the finalization request that the tx broadcast for it. */
type SubmitResultWithdrawal = l2Ops.SubmitResult['withdrawals'][number] & {
  /** The broadcast L1 operation and its id. Undefined when the withdrawal does not broadcast its request. */
  finalizationRequest?: { operation: BroadcastL1Operation; operationId: `0x${string}` };
};
export type SubmitResult = Omit<l2Ops.SubmitResult, 'withdrawals'> & { withdrawals: SubmitResultWithdrawal[] };

type RefundArgs<M extends 'refundFrozenNotes' | 'refundFrozenDeposits' | 'refundUnprocessedDeposit'> = Omit<
  Parameters<BridgePortal[M]>[0],
  'executorCall'
> &
  RefundTip;

export type Portal = Omit<
  BridgePortal,
  | 'withdraw'
  | 'withdrawOps'
  | 'prebuiltOps'
  | 'submit'
  | 'refundFrozenNotes'
  | 'refundFrozenDeposits'
  | 'refundUnprocessedDeposit'
> &
  PortalPeriphery & {
    /** L1 account the test harness submits from. */
    l1Account(): EthAddress;
    /** Queue prebuilt operations onto the pending-ops buffer. Send with {@link submit}. */
    prebuiltOps(...operations: l2Ops.Operation[]): Portal;
    /**
     * The bridge's `submit`. A withdrawal staged with a `broadcaster` here also carries the finalization request that
     * the tx broadcast.
     */
    submit(...args: Parameters<BridgePortal['submit']>): Promise<SubmitResult>;
    /**
     * L2 -> L1 withdraw initiation through the plain withdrawal executor: spends notes on L2 and emits the L2 -> L1
     * withdrawal message.
     */
    withdraw(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
    ): Promise<SubmitResult>;
    /**
     * Stage an L2 -> L1 withdraw initiation through the plain withdrawal executor onto the pending-ops buffer. Send
     * with {@link submit}. With `broadcaster`, the tx also broadcasts the finalization request through it.
     */
    withdrawOps(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
      broadcaster?: BroadcasterContract,
    ): Portal;
    /**
     * {@link withdrawOps} through the stablecoin withdrawal executor, paid in the portal's asset. `l1Recipient` is also
     * the recovery account. With `broadcaster`, the finalization request targets the executor's withdrawal subsidy.
     */
    stablecoinWithdrawalOps(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
      broadcaster?: BroadcasterContract,
    ): Portal;
    /** The bridge's refunds through the plain withdrawal executor, which pays `processorTip` to `tipRecipient`. */
    refundFrozenNotes(args: RefundArgs<'refundFrozenNotes'>): Promise<void>;
    refundFrozenDeposits(args: RefundArgs<'refundFrozenDeposits'>): Promise<void>;
    refundUnprocessedDeposit(args: RefundArgs<'refundUnprocessedDeposit'>): Promise<void>;
  };

const bridges = new WeakMap<Portal, BridgePortal>();

/** The bridge portal that `portal` extends, which oxide's factory knows it by. */
export function bridgeOf(portal: Portal): BridgePortal {
  const bridge = bridges.get(portal);
  if (!bridge) {
    throw new Error('The portal was not made by withPeriphery');
  }
  return bridge;
}

/** Adds `periphery` and the withdrawals and refunds through it to `bridge`. */
export function withPeriphery(bridge: BridgePortal, rollupSetup: AppRollupRoot, periphery: PortalPeriphery): Portal {
  const broadcastParams = (broadcaster?: BroadcasterContract) =>
    broadcaster && {
      broadcaster,
      portal: bridge.portal.address,
      payoutToken: EthAddress.fromString(bridge.token.address),
    };
  // The broadcast parameters of each withdrawal staged since the last submit, in order.
  let staged: (FinalizationRequestBroadcastParams | undefined)[] = [];
  const stage = (operations: l2Ops.Operation[], params?: FinalizationRequestBroadcastParams): Portal => {
    staged.push(...operations.filter(op => op.kind === 'withdraw').map(() => params));
    BridgePortal.prototype.prebuiltOps.call(bridge, ...operations);
    return portal;
  };
  const portal: Portal = Object.assign(bridge, periphery, {
    prebuiltOps: (...operations: l2Ops.Operation[]): Portal => stage(operations),
    submit: async (...args: Parameters<BridgePortal['submit']>): Promise<SubmitResult> => {
      const params = staged;
      staged = [];
      const result = await BridgePortal.prototype.submit.apply(bridge, args);
      return {
        ...result,
        withdrawals: result.withdrawals.map((withdrawal, k) => {
          const request = params[k];
          return request
            ? {
                ...withdrawal,
                finalizationRequest: finalizationRequestOf(request, withdrawal.finalizationData, result.receipt.txHash),
              }
            : withdrawal;
        }),
      };
    },
    l1Account: (): EthAddress =>
      EthAddress.fromString(rollupSetup.context.deployL1ContractsValues.l1Client.account.address),
    withdraw: (from: AztecAddress, l1Recipient: EthAddress, amount: bigint, relayerTip = 0n, proverTip = 0n) =>
      portal.withdrawOps(from, l1Recipient, amount, relayerTip, proverTip).submit(from),
    withdrawOps: (
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip = 0n,
      proverTip = 0n,
      broadcaster?: BroadcasterContract,
    ): Portal => {
      const params = broadcastParams(broadcaster);
      const operation = buildPlainWithdrawal({
        from,
        executor: periphery.plainWithdrawalExecutor,
        recipient: l1Recipient,
        relayerTip,
        amount,
        proverTip,
        finalizationRequestBroadcastParams: params,
      });
      return stage([operation], params);
    },
    stablecoinWithdrawalOps: (
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip = 0n,
      proverTip = 0n,
      broadcaster?: BroadcasterContract,
    ): Portal => {
      const params = broadcastParams(broadcaster);
      const { operation } = buildStablecoinWithdrawal({
        from,
        executor: periphery.stablecoinWithdrawalExecutor,
        recipient: l1Recipient,
        relayerTip,
        amount,
        proverTip,
        recoveryAccount: l1Recipient,
        finalizationRequestBroadcastParams: params,
      });
      // The stablecoin withdrawal's request targets the executor's withdrawal subsidy.
      return stage([operation], params && { ...params, target: periphery.stablecoinWithdrawalExecutor.subsidy });
    },
    refundFrozenNotes: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundFrozenNotes'>) =>
      BridgePortal.prototype.refundFrozenNotes.call(bridge, {
        ...args,
        executorCall: plainExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
    refundFrozenDeposits: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundFrozenDeposits'>) =>
      BridgePortal.prototype.refundFrozenDeposits.call(bridge, {
        ...args,
        executorCall: plainExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
    refundUnprocessedDeposit: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundUnprocessedDeposit'>) =>
      BridgePortal.prototype.refundUnprocessedDeposit.call(bridge, {
        ...args,
        executorCall: plainExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
  });
  bridges.set(portal, bridge);
  return portal;
}

/**
 * Route a refund through the canonical plain withdrawal executor: it pays `relayerTip` to
 * `tipRecipient` and the remainder to `l1Recipient`. The executor also pays its withdrawal subsidy
 * to a non-zero `tipRecipient`. A `tipRecipient` that the caller does not give defaults to the
 * submitting L1 account when there is a tip to pay.
 */
export function plainExecutorCall(
  portal: Portal,
  l1Recipient: EthAddress,
  opts: { relayerTip?: bigint; tipRecipient?: EthAddress } = {},
): ExecutorCall {
  const relayerTip = opts.relayerTip ?? 0n;
  const tipRecipient = opts.tipRecipient ?? (relayerTip > 0n ? portal.l1Account() : EthAddress.ZERO);
  return buildPlainExecutorCall({
    executor: portal.plainWithdrawalExecutor.address,
    recipient: l1Recipient,
    relayerTip,
    tipRecipient,
  });
}
