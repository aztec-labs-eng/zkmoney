import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';

import { type Address, type Hex, type PublicClient, parseAbi, parseAbiItem } from 'viem';

import { MigrationSubsidyAbi } from './artifacts.js';

export const MigrationFlow = {
  Withdrawal: 0,
  FrozenNotesRefund: 1,
  FrozenDepositsRefund: 2,
  UnprocessedDepositRefund: 3,
} as const;
export type MigrationFlow = (typeof MigrationFlow)[keyof typeof MigrationFlow];

const MIGRATION_PROJECT = 'migration';

export const MIGRATION_SUBSIDY_MAX_PRICE_AGE_SECONDS = 3900n;

const MIGRATED = parseAbiItem(
  'event Migrated(uint8 flow, bytes32 indexed recipientCommitment, uint256 migrated, address tipRecipient, uint256 relayerTip)',
);

const AGGREGATOR_ABI = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
]);

const FROZEN_ABI = parseAbi(['function $frozen() view returns (bool)']);

const BALANCE_OF_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);

export interface DeploymentFeature {
  project: string;
  bridges: Record<string, string>;
  contracts: Record<string, string>;
  variables?: Record<string, string | number | boolean>;
}

export interface MigrationFeature {
  id: string;
  executor: Address;
  subsidy: Address;
  payoutToken: Address;
  destinationBridge: string;
}

export function findMigrationFeature(
  features: Record<string, DeploymentFeature> | undefined,
  sourcePortal: Address,
): MigrationFeature | undefined {
  const matches = Object.entries(features ?? {}).filter(([, feature]) => {
    const source = feature.project === MIGRATION_PROJECT ? feature.variables?.sourcePortal : undefined;
    return typeof source === 'string' && source.toLowerCase() === sourcePortal.toLowerCase();
  });
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length > 1) {
    throw new Error(
      `More than one migration feature serves the portal ${sourcePortal}: ${matches.map(([id]) => id).join(', ')}.`,
    );
  }
  const [id, feature] = matches[0]!;
  const executor = feature.contracts.migrationExecutor;
  const subsidy = feature.contracts.migrationExecutorSubsidy;
  const payoutToken = feature.variables?.payoutToken;
  const destinationBridge = feature.bridges.destination;
  if (!executor || !subsidy || typeof payoutToken !== 'string' || !destinationBridge) {
    throw new Error(
      `Migration feature ${id} must have contracts.migrationExecutor, contracts.migrationExecutorSubsidy, variables.payoutToken and bridges.destination.`,
    );
  }
  return {
    id,
    executor: executor as Address,
    subsidy: subsidy as Address,
    payoutToken: payoutToken as Address,
    destinationBridge,
  };
}

export interface MigrationSubsidyTerms {
  subsidy: Address;
  token: Address;
  tokenDecimals: number;
  sourcePortal: Address;
  destinationPortal: Address;
  executor: Address;
  operationExecutorCodeHash: Hex;
  gasCeilings: { withdrawal: bigint; frozenNotes: bigint; frozenDeposits: bigint; unprocessedDeposit: bigint };
  freshBalanceGas: bigint;
  priceFeed: { address: Address; decimals: number };
}

export interface MigrationSubsidyState {
  balance: bigint;
  config: { targetRelayerProfit: bigint; maxSubsidyPerOperation: bigint; minMigratedAmount: bigint };
  sourceFrozen: boolean;
  priceFeed: { answer: bigint; updatedAt: bigint };
}

export type MigrationSubsidyStatus = Omit<MigrationSubsidyTerms, 'priceFeed'> &
  Omit<MigrationSubsidyState, 'priceFeed'> & {
    priceFeed: MigrationSubsidyTerms['priceFeed'] & MigrationSubsidyState['priceFeed'];
  };

type MulticallClient = Pick<PublicClient, 'readContract'> & Partial<Pick<PublicClient, 'multicall'>>;

export async function readMigrationSubsidyTerms(
  publicClient: Pick<PublicClient, 'readContract'>,
  subsidy: Address,
): Promise<MigrationSubsidyTerms> {
  const contract = { address: subsidy, abi: MigrationSubsidyAbi } as const;
  const ceiling = (flow: MigrationFlow) =>
    publicClient.readContract({ ...contract, functionName: 'migrationGasCeiling', args: [flow] });
  const [
    token,
    tokenDecimals,
    sourcePortal,
    destinationPortal,
    executor,
    operationExecutorCodeHash,
    withdrawal,
    frozenNotes,
    frozenDeposits,
    unprocessedDeposit,
    freshBalanceGas,
    priceFeed,
  ] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'TOKEN' }),
    publicClient.readContract({ ...contract, functionName: 'TOKEN_DECIMALS' }),
    publicClient.readContract({ ...contract, functionName: 'SOURCE_PORTAL' }),
    publicClient.readContract({ ...contract, functionName: 'DESTINATION_PORTAL' }),
    publicClient.readContract({ ...contract, functionName: 'EXECUTOR' }),
    publicClient.readContract({ ...contract, functionName: 'OPERATION_EXECUTOR_CODEHASH' }),
    ceiling(MigrationFlow.Withdrawal),
    ceiling(MigrationFlow.FrozenNotesRefund),
    ceiling(MigrationFlow.FrozenDepositsRefund),
    ceiling(MigrationFlow.UnprocessedDepositRefund),
    publicClient.readContract({ ...contract, functionName: 'FRESH_BALANCE_GAS' }),
    publicClient.readContract({ ...contract, functionName: 'PRICE_FEED' }),
  ]);
  const feedDecimals = await publicClient.readContract({
    address: priceFeed,
    abi: AGGREGATOR_ABI,
    functionName: 'decimals',
  });
  return {
    subsidy,
    token,
    tokenDecimals: Number(tokenDecimals),
    sourcePortal,
    destinationPortal,
    executor,
    operationExecutorCodeHash,
    gasCeilings: { withdrawal, frozenNotes, frozenDeposits, unprocessedDeposit },
    freshBalanceGas,
    priceFeed: { address: priceFeed, decimals: Number(feedDecimals) },
  };
}

export async function readMigrationSubsidyState(
  publicClient: MulticallClient,
  terms: Pick<MigrationSubsidyTerms, 'subsidy' | 'token' | 'sourcePortal' | 'priceFeed'>,
): Promise<MigrationSubsidyState> {
  const contracts = [
    { address: terms.token, abi: BALANCE_OF_ABI, functionName: 'balanceOf', args: [terms.subsidy] },
    { address: terms.subsidy, abi: MigrationSubsidyAbi, functionName: '$config' },
    { address: terms.sourcePortal, abi: FROZEN_ABI, functionName: '$frozen' },
    { address: terms.priceFeed.address, abi: AGGREGATOR_ABI, functionName: 'latestRoundData' },
  ] as const;
  const [balance, config, sourceFrozen, round] = publicClient.multicall
    ? await publicClient.multicall({ contracts, allowFailure: false })
    : await Promise.all(contracts.map(request => publicClient.readContract(request as never)));
  const [targetRelayerProfit, maxSubsidyPerOperation, minMigratedAmount] = config as readonly [bigint, bigint, bigint];
  const feedRound = round as readonly [bigint, bigint, bigint, bigint, bigint];
  return {
    balance: balance as bigint,
    config: { targetRelayerProfit, maxSubsidyPerOperation, minMigratedAmount },
    sourceFrozen: sourceFrozen as boolean,
    priceFeed: { answer: feedRound[1], updatedAt: feedRound[3] },
  };
}

export function migrationSubsidyStatus(
  terms: MigrationSubsidyTerms,
  state: MigrationSubsidyState,
): MigrationSubsidyStatus {
  return { ...terms, ...state, priceFeed: { ...terms.priceFeed, ...state.priceFeed } };
}

export async function readMigrationSubsidyStatus(
  publicClient: MulticallClient,
  subsidy: Address,
): Promise<MigrationSubsidyStatus> {
  const terms = await readMigrationSubsidyTerms(publicClient, subsidy);
  return migrationSubsidyStatus(terms, await readMigrationSubsidyState(publicClient, terms));
}

export interface MigrationSubsidyEstimateArgs {
  flow: MigrationFlow;
  gasPriceWei: bigint;
  baseFeeWei?: bigint;
  usdPerEth?: number;
}

export function estimateMigrationSubsidy(status: MigrationSubsidyStatus, args: MigrationSubsidyEstimateArgs): bigint {
  const gas = migrationGasCeilingOf(status, args.flow) + status.freshBalanceGas;
  const tokenPerEth = tokenWeiPerEth(status, args.usdPerEth);
  if (gas === 0n || tokenPerEth === 0n) {
    return 0n;
  }
  const gasPrice =
    args.baseFeeWei === undefined ? args.gasPriceWei : min(args.gasPriceWei, args.baseFeeWei + MAX_PRIORITY_FEE_WEI);
  const gasCost = (gas * gasPrice * tokenPerEth) / 10n ** 18n;
  return min(gasCost + status.config.targetRelayerProfit, status.config.maxSubsidyPerOperation);
}

export interface CanMigrateArgs extends Omit<MigrationSubsidyEstimateArgs, 'usdPerEth'> {
  migratedAmount: bigint;
  nowSeconds: bigint;
}

export function canMigrate(status: MigrationSubsidyStatus, args: CanMigrateArgs): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!status.sourceFrozen) {
    reasons.push('The old portal is not frozen, so the subsidy pays nothing.');
  }
  if (args.migratedAmount < status.config.minMigratedAmount) {
    reasons.push(
      `The migrated amount ${args.migratedAmount} is below the subsidy minimum ${status.config.minMigratedAmount}.`,
    );
  }
  if (status.priceFeed.updatedAt > args.nowSeconds) {
    reasons.push('The price feed answer is dated in the future, so the subsidy pays nothing.');
  } else if (args.nowSeconds - status.priceFeed.updatedAt > MIGRATION_SUBSIDY_MAX_PRICE_AGE_SECONDS) {
    reasons.push('The price feed answer is stale, so the subsidy pays nothing.');
  }
  const { flow, gasPriceWei, baseFeeWei } = args;
  const payout = estimateMigrationSubsidy(status, { flow, gasPriceWei, baseFeeWei });
  if (payout === 0n) {
    reasons.push('The subsidy pays nothing: its config or the ETH price is zero.');
  } else if (status.balance < payout) {
    reasons.push(`The subsidy balance ${status.balance} is below the estimated payout ${payout}.`);
  }
  return { ok: reasons.length === 0, reasons };
}

export interface MigrationExecution {
  txHash: Hex;
  blockNumber: bigint;
  flow: MigrationFlow;
  migrated: bigint;
  relayerTip: bigint;
}

export async function findMigrationExecution(
  publicClient: Pick<PublicClient, 'getLogs'>,
  executor: Address,
  recipientCommitment: Hex,
  fromBlock: bigint,
  toBlock?: bigint,
): Promise<MigrationExecution | undefined> {
  const [log] = await publicClient.getLogs({
    address: executor,
    event: MIGRATED,
    args: { recipientCommitment },
    fromBlock,
    toBlock,
  });
  if (!log || log.transactionHash === null || log.blockNumber === null) {
    return undefined;
  }
  return {
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
    flow: Number(log.args.flow) as MigrationFlow,
    migrated: log.args.migrated!,
    relayerTip: log.args.relayerTip!,
  };
}

function migrationGasCeilingOf(status: MigrationSubsidyStatus, flow: MigrationFlow): bigint {
  switch (flow) {
    case MigrationFlow.Withdrawal:
      return status.gasCeilings.withdrawal;
    case MigrationFlow.FrozenNotesRefund:
      return status.gasCeilings.frozenNotes;
    case MigrationFlow.FrozenDepositsRefund:
      return status.gasCeilings.frozenDeposits;
    default:
      return status.gasCeilings.unprocessedDeposit;
  }
}

function tokenWeiPerEth(status: MigrationSubsidyStatus, usdPerEth: number | undefined): bigint {
  const usd = 10n ** BigInt(status.tokenDecimals);
  if (usdPerEth !== undefined) {
    if (!Number.isFinite(usdPerEth) || usdPerEth <= 0) {
      return 0n;
    }
    const PRICE_DECIMALS = 8;
    return (BigInt(Math.round(usdPerEth * 10 ** PRICE_DECIMALS)) * usd) / 10n ** BigInt(PRICE_DECIMALS);
  }
  const { answer, decimals } = status.priceFeed;
  if (answer < 0n) {
    return 0n;
  }
  return (answer * usd) / 10n ** BigInt(decimals);
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
