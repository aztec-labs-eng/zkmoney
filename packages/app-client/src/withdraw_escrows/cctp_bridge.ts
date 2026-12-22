import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  CCTP_HYPEREVM_DOMAIN,
  type CctpBridgeEscrowArgs,
  CctpBridgeRoute,
  type CctpFinality,
  encodeCctpBridgeEscrowArgs,
  encodeCctpBridgeEscrowDeploy,
} from '@obsidion/l1-contracts/cctp_bridge_on_withdraw.js';

import { type CctpFee, cctpMaxFee } from '../quotes/providers/cctp_api.js';
import {
  type EscrowFundingArgs,
  type EscrowWithdrawal,
  type EscrowWithdrawalArgs,
  buildEscrowWithdrawal,
  swappedAtFloor,
  swappedAtPeg,
} from './escrow_withdrawal.js';
import { type HyperliquidApiOptions, fetchHyperCoreAccountExists } from './hypercore_api.js';

export type CctpBridgeDestination = {
  name: string;
  domain: number;
  route: CctpBridgeRoute;
  minReceived: bigint;
  deliveryFee: bigint;
};

export const CCTP_FORWARDING_EVM_DOMAINS = {
  arbitrum: 3,
  arc: 26,
  avalanche: 1,
  base: 6,
  codex: 12,
  edge: 28,
  hyperEvm: CCTP_HYPEREVM_DOMAIN,
  ink: 21,
  linea: 11,
  monad: 15,
  opMainnet: 2,
  plume: 22,
  polygon: 7,
  sei: 16,
  sonic: 13,
  unichain: 10,
  worldChain: 14,
  xdc: 18,
} as const;

export type CctpForwardingEvmChain = keyof typeof CCTP_FORWARDING_EVM_DOMAINS;

export function cctpEvmDestination(chain: CctpForwardingEvmChain): CctpBridgeDestination {
  return {
    name: chain,
    domain: CCTP_FORWARDING_EVM_DOMAINS[chain],
    route: CctpBridgeRoute.Direct,
    minReceived: 1_000_000n,
    deliveryFee: 0n,
  };
}

export const HYPERCORE_ACCOUNT_ACTIVATION_FEE = 1_000_000n;

export async function hyperCoreDestination(
  account: EthAddress,
  options: HyperliquidApiOptions = {},
): Promise<CctpBridgeDestination> {
  const accountExists = await fetchHyperCoreAccountExists(account, options);
  return {
    name: 'HyperCore',
    domain: CCTP_HYPEREVM_DOMAIN,
    route: CctpBridgeRoute.HyperCoreSpot,
    minReceived: 1_000_000n,
    deliveryFee: accountExists ? 0n : HYPERCORE_ACCOUNT_ACTIVATION_FEE,
  };
}

export type CctpBridgeQuoteArgs = EscrowFundingArgs &
  Pick<CctpBridgeOnWithdrawArgs, 'destination' | 'minFinalityThreshold'>;

export type CctpBridgeQuote = {
  maxFee: bigint;
  minReceived: bigint;
};

export function quoteCctpBridge(args: CctpBridgeQuoteArgs, fees: CctpFee[]): CctpBridgeQuote {
  const maxFee = computeMaxFee(args, fees);
  return { maxFee, minReceived: checkedMinReceived({ ...args, maxFee }) };
}

export interface CctpBridgeOnWithdrawArgs extends EscrowWithdrawalArgs {
  cctpBridgeEscrowFactory: EthAddress;
  destination: CctpBridgeDestination;
  recipient: EthAddress;
  minFinalityThreshold: CctpFinality;
  maxFee: bigint;
}

export type CctpBridgeOnWithdraw = EscrowWithdrawal<CctpBridgeEscrowArgs>;

export function buildCctpBridgeOnWithdraw(args: CctpBridgeOnWithdrawArgs): CctpBridgeOnWithdraw {
  const { destination, maxFee } = args;
  checkedMinReceived(args);

  return buildEscrowWithdrawal(
    ({ nonce, recoveryCommitment }) => {
      const escrowArgs: CctpBridgeEscrowArgs = {
        route: destination.route,
        destinationDomain: destination.domain,
        recipient: args.recipient.toString(),
        minFinalityThreshold: args.minFinalityThreshold,
        maxFee,
        recoveryCommitment,
        relayerTip: args.relayerTip,
        nonce,
      };
      return {
        escrowArgs,
        encodedArgs: encodeCctpBridgeEscrowArgs(escrowArgs),
        deployCalldata: encodeCctpBridgeEscrowDeploy(escrowArgs),
      };
    },
    { args, factory: args.cctpBridgeEscrowFactory },
  );
}

function computeMaxFee(args: CctpBridgeQuoteArgs, fees: CctpFee[]): bigint {
  const finalityThreshold: number = args.minFinalityThreshold;
  const fee = fees.find(entry => entry.finalityThreshold === finalityThreshold);
  if (!fee) {
    throw new Error(`CCTP fees have no forwardFee at finality ${args.minFinalityThreshold}`);
  }
  return cctpMaxFee(fee, swappedAtPeg(args));
}

function checkedMinReceived(
  args: EscrowFundingArgs & Pick<CctpBridgeOnWithdrawArgs, 'destination' | 'maxFee'>,
): bigint {
  const { destination, maxFee } = args;
  const minBurnAmount = swappedAtFloor(args);
  if (minBurnAmount <= maxFee) {
    throw new Error(
      `the burn at the swap floor (${minBurnAmount}) must be above maxFee (${maxFee}), or the escrow reverts`,
    );
  }
  const minReceived = minBurnAmount - maxFee - destination.deliveryFee;
  if (minReceived < destination.minReceived) {
    throw new Error(
      `${destination.name} needs at least ${destination.minReceived} USDC units to arrive, but at the swap floor, ` +
        `after a maxFee of ${maxFee} and a delivery fee of ${destination.deliveryFee}, only ${minReceived} would`,
    );
  }
  return minReceived;
}
