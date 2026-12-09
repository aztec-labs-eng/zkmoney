import { type Hex, hexToNumber, toFunctionSelector } from 'viem';

/**
 * What a sponsored function's target is, for a deployer to turn into addresses:
 *
 * - `exitAdapter`: the deployment's `RelayWithdrawalAdapter`.
 * - `depositSubsidy`: the `DepositSubsidy` of each bridge whose SIPAs come from a factory per SIPA type.
 * - `intentDepositSubsidy`: the deposit subsidy of each bridge whose SIPAs come from the intent factory.
 * - `migrationSourcePortal`: the old portal of each migration feature.
 * - `fpcFunderFeePool`: the `FPCFunderFeePool` of the deployment's fees.
 * - `entryPoint`: the ERC-4337 EntryPoint that record updates run through.
 */
export type RelaySponsoredTarget =
  | 'exitAdapter'
  | 'depositSubsidy'
  | 'intentDepositSubsidy'
  | 'migrationSourcePortal'
  | 'fpcFunderFeePool'
  | 'entryPoint';

/** One L1 function that a `RelaySponsor` pays for. */
export interface RelaySponsoredFunction {
  target: RelaySponsoredTarget;
  /** The canonical signature. The sponsor keys its gas limit by the selector of this signature. */
  signature: string;
  /** The most gas that a request for the function can ask for. The sponsor's admin can raise it, never lower it. */
  gasLimit: bigint;
  /**
   * The function runs calls that its caller chooses, so paying for it pays for any L1 call. A deployer sponsors it only
   * when its operator names the target.
   */
  open?: true;
}

const WITHDRAWAL = '(address,(address,bytes32,uint256,uint256,uint256),uint256,uint256,bytes32,bytes32,bytes32,uint8)';
const WITNESS = 'uint256,uint256,uint256,bytes32[]';
const USER_OPERATION = '(address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)';

/**
 * Every L1 function that a `RelaySponsor` pays for, and its gas limit. The sponsor checks a request's target and
 * selector and nothing else, so each function here has one address per deployment and checks its own arguments.
 */
export const RELAY_SPONSORED_FUNCTIONS: readonly RelaySponsoredFunction[] = [
  // Withdrawals. A plain `withdraw4` used 166k gas, and a `withdraw32` of 12 transfers used 480k. The stablecoin
  // executor's payload also fits `withdraw4`, so its limit covers a payout swapped to USDT with a gas share of ETH:
  // the route's and the gas share's ceilings of `StablecoinWithdrawalSubsidy`, plus the adapter's frame.
  {
    target: 'exitAdapter',
    signature: `withdraw4(${WITHDRAWAL},bytes32[4],${WITNESS})`,
    gasLimit: 650_000n,
  },
  {
    target: 'exitAdapter',
    signature: `withdraw32(${WITHDRAWAL},bytes32[32],${WITNESS})`,
    gasLimit: 800_000n,
  },
  {
    target: 'exitAdapter',
    signature: `withdraw128(${WITHDRAWAL},bytes32[128],${WITNESS})`,
    gasLimit: 2_500_000n,
  },

  // Sweeps. A SIPA has an address per user, so a sweep goes through the subsidy of its bridge, which sweeps any SIPA
  // of a factory that it lists. One limit covers every SIPA type: the largest listed sweep gas ceiling is the
  // registration's 855k, a swap of USDT adds 136k and a deployment 60k.
  {
    target: 'depositSubsidy',
    signature: 'sweepForSubsidy(address,address,address,bytes,bytes)',
    gasLimit: 1_200_000n,
  },
  {
    target: 'depositSubsidy',
    signature: 'deployAndSweepForSubsidy(address,bytes32,bool,address,address,bytes,bytes)',
    gasLimit: 1_300_000n,
  },
  {
    target: 'intentDepositSubsidy',
    signature: 'sweepForSubsidy(address,address,address,bytes,bytes)',
    gasLimit: 1_200_000n,
  },
  {
    target: 'intentDepositSubsidy',
    signature: 'deployAndSweepForSubsidy(address,uint8,bytes32,bool,address,address,bytes,bytes)',
    gasLimit: 1_300_000n,
  },

  // Migrations. The `MigrationSubsidy` takes calls from an `OperationExecutor` only, so a relayed migration calls the
  // old portal. One limit covers each refund: the subsidy's largest gas ceiling is 3.11M, for frozen notes.
  {
    target: 'migrationSourcePortal',
    signature: 'refundFrozenNotes((address,bytes,bytes,uint256,bytes32[],bytes,bytes))',
    gasLimit: 3_400_000n,
  },
  {
    target: 'migrationSourcePortal',
    signature: 'refundFrozenDeposits((address,bytes,bytes,uint256,bytes32[],bytes,bytes))',
    gasLimit: 3_400_000n,
  },
  {
    target: 'migrationSourcePortal',
    signature: 'refundUnprocessedDeposit((address,bytes,bytes,uint256,bytes32,bytes32,uint256,bytes,bytes))',
    gasLimit: 3_400_000n,
  },
  // The refund of one frozen deposit, on a portal from before batched refunds.
  {
    target: 'migrationSourcePortal',
    signature: 'refundFrozenDeposit((address,bytes,bytes,uint256,bytes32,bytes,bytes))',
    gasLimit: 3_400_000n,
  },

  // FPC funding. The funder pulls from the fee pool and sends one message to the Inbox.
  { target: 'fpcFunderFeePool', signature: 'depositAsFeeJuice()', gasLimit: 400_000n },

  // Record updates: `USER_OP_VERIFICATION_GAS` and `RECORD_UPDATE_CALL_GAS` of a passkey user operation, and the
  // EntryPoint's own gas. `handleOps` runs any user operation of any account.
  {
    target: 'entryPoint',
    signature: `handleOps(${USER_OPERATION}[],address)`,
    gasLimit: 1_200_000n,
    open: true,
  },
];

/** The selector of a sponsored function, as the `u32` that `RelaySponsor.increase_max_gas_limit` takes. */
export function relaySponsoredSelector(fn: Pick<RelaySponsoredFunction, 'signature'>): number {
  return hexToNumber(relaySponsoredSelectorHex(fn));
}

export function relaySponsoredSelectorHex(fn: Pick<RelaySponsoredFunction, 'signature'>): Hex {
  return toFunctionSelector(fn.signature);
}
