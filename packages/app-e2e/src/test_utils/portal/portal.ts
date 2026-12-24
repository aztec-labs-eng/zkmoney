// zk.money's half of the portal handle: the periphery of a test portal, and the withdrawals and refunds that pay through
// its executor, on top of oxide's bridge portal (`@oxide/end-to-end`). Each one keeps the signature it has on oxide
// c6806ecc. Oxide's own withdrawals and refunds pay the recipient as its own executor.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { Portal as BridgePortal } from '@oxide/end-to-end/dest/src/test_utils/portal/portal.js';
import type { ExecutorCall } from '@oxide/l1-contracts';
import type * as l2Ops from '@oxide/oxide-client/l2_operations.js';

import { type FeePoolCut, buildMultiStepWithdrawal } from '@obsidion/app-client/executors/multi_step_withdrawal.js';
import { buildMultiStepPayoutCall } from '@obsidion/l1-contracts/multi_step/index.js';

import type { AppRollupRoot } from '../rollup/rollup_setup.js';

/** The contracts that zk.money deploys next to each test portal. */
export interface PortalPeriphery {
  /** The `MultiStepExecutor` that withdrawals and refunds pay out through. */
  multiStepExecutor: EthAddress;
  /** What each withdrawal of {@link Portal.payoutBurn} pays the fee pool. */
  feePoolCut: FeePoolCut;
}

/** The relayer tip of a refund, which the multi-step executor pays. */
interface RefundTip {
  processorTip?: bigint;
  tipRecipient?: EthAddress;
}

type RefundArgs<M extends 'refundFrozenNotes' | 'refundFrozenDeposits' | 'refundUnprocessedDeposit'> = Omit<
  Parameters<BridgePortal[M]>[0],
  'executorCall'
> &
  RefundTip;

export type Portal = Omit<
  BridgePortal,
  'withdraw' | 'withdrawOps' | 'prebuiltOps' | 'refundFrozenNotes' | 'refundFrozenDeposits' | 'refundUnprocessedDeposit'
> &
  PortalPeriphery & {
    /** L1 account the test harness submits from. */
    l1Account(): EthAddress;
    /** Queue prebuilt operations onto the pending-ops buffer. Send with {@link submit}. */
    prebuiltOps(...operations: l2Ops.Operation[]): Portal;
    /**
     * The burn that pays `amount`, less the fee pool cut and the tips, to `l1Recipient` through the multi-step
     * executor. `l1Recipient` is also the recovery account.
     */
    payoutBurn(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
    ): l2Ops.WithdrawOperation;
    /**
     * L2 -> L1 withdraw initiation through the multi-step executor: spends notes on L2 and emits the L2 -> L1 withdrawal
     * message.
     */
    withdraw(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
    ): Promise<l2Ops.SubmitResult>;
    /** Stage the {@link payoutBurn} of these arguments onto the pending-ops buffer. Send with {@link submit}. */
    withdrawOps(
      from: AztecAddress,
      l1Recipient: EthAddress,
      amount: bigint,
      relayerTip?: bigint,
      proverTip?: bigint,
    ): Portal;
    /** The bridge's refunds through the multi-step executor, which pays `processorTip` to `tipRecipient`. */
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
  const payoutBurn = (
    from: AztecAddress,
    l1Recipient: EthAddress,
    amount: bigint,
    relayerTip = 0n,
    proverTip = 0n,
  ): l2Ops.WithdrawOperation =>
    buildMultiStepWithdrawal({
      from,
      executor: periphery.multiStepExecutor,
      relayerTip,
      feePoolCut: periphery.feePoolCut,
      compiledRoute: { transfers: [], steps: [], remainderRecipient: l1Recipient.toChecksumString() },
      amount,
      proverTip,
      recipient: l1Recipient,
      recoveryAccount: l1Recipient,
    }).operation;
  const portal: Portal = Object.assign(bridge, periphery, {
    l1Account: (): EthAddress =>
      EthAddress.fromString(rollupSetup.context.deployL1ContractsValues.l1Client.account.address),
    payoutBurn,
    withdraw: (...args: Parameters<typeof payoutBurn>) => portal.withdrawOps(...args).submit(args[0]),
    withdrawOps: (...args: Parameters<typeof payoutBurn>): Portal => portal.prebuiltOps(payoutBurn(...args)),
    refundFrozenNotes: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundFrozenNotes'>) =>
      BridgePortal.prototype.refundFrozenNotes.call(bridge, {
        ...args,
        executorCall: payoutExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
    refundFrozenDeposits: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundFrozenDeposits'>) =>
      BridgePortal.prototype.refundFrozenDeposits.call(bridge, {
        ...args,
        executorCall: payoutExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
    refundUnprocessedDeposit: ({ processorTip, tipRecipient, ...args }: RefundArgs<'refundUnprocessedDeposit'>) =>
      BridgePortal.prototype.refundUnprocessedDeposit.call(bridge, {
        ...args,
        executorCall: payoutExecutorCall(portal, args.l1Recipient, { relayerTip: processorTip, tipRecipient }),
      }),
  });
  bridges.set(portal, bridge);
  return portal;
}

/**
 * Route a refund through the portal's multi-step executor: it pays `relayerTip` to
 * `tipRecipient` and the remainder to `l1Recipient`. A `tipRecipient` that the caller does not give
 * defaults to the submitting L1 account when there is a tip to pay.
 */
export function payoutExecutorCall(
  portal: Portal,
  l1Recipient: EthAddress,
  opts: { relayerTip?: bigint; tipRecipient?: EthAddress } = {},
): ExecutorCall {
  const relayerTip = opts.relayerTip ?? 0n;
  const tipRecipient = opts.tipRecipient ?? (relayerTip > 0n ? portal.l1Account() : EthAddress.ZERO);
  return buildMultiStepPayoutCall({
    executor: portal.multiStepExecutor,
    recipient: l1Recipient,
    relayerTip,
    tipRecipient,
  });
}
