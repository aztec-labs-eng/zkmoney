import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TestERC20Abi } from '@oxide/l1-contracts';

import type { PendingL1Operation } from '@obsidion/oxide-relayer/index.js';
import { readFileSync } from 'node:fs';
import { type Address, type Hex, parseGwei } from 'viem';
import { expect } from 'vitest';

import { RELAYER_QUIET_PRIORITY_FEE_PER_GAS, holdL1BaseFee, setEthUsdPrice } from './l1/gas.js';
import { feedAnswer } from './l1/price_feed_stub.js';
import {
  type RelayerTransaction,
  expectRelayerTransactionPaysItsGas,
  readRelayerTransaction,
} from './l1/relayer_transaction.js';
import type { RelayerDecision } from './relayer_harness.js';
import type { RollupSetup } from './rollup/rollup_setup.js';

export interface GasRung {
  name: string;
  baseFeeWei: bigint;
  ethUsd?: bigint;
}

export const FIVE_GWEI_RUNG: GasRung = { name: '5 gwei', baseFeeWei: parseGwei('5') };

export const CORNER_RUNG: GasRung = {
  name: 'the target corner (5 gwei, ETH $5,000)',
  baseFeeWei: parseGwei('5'),
  ethUsd: 5_000n,
};

export function readRootJson(path: string) {
  return JSON.parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8'));
}

export interface GasRow {
  coverGas: number;
  unpricedGas: number;
}
export const GAS_ROWS: Record<string, GasRow> = readRootJson(
  'packages/l1-contracts/solidity/subsidy-check/gas.json',
).rows;

export const LADDER_ETH_USD = 2_741n;

export function rungEthUsd(rung: GasRung): bigint {
  return rung.ethUsd ?? LADDER_ETH_USD;
}

const GATE_ETH_USD = 1_000_000_000n;

export const RUNG_SUBSIDY_BOUND = 100n * 10n ** 18n;

export async function closeGate(rollupSetup: RollupSetup): Promise<void> {
  await setEthUsdPrice(rollupSetup, feedAnswer(GATE_ETH_USD));
}

async function decideAtRung(
  rollupSetup: RollupSetup,
  relayer: Pick<LadderRelayer, 'waitForDecision'>,
  operationId: Hex,
  rung: GasRung,
): Promise<{ decision: RelayerDecision; baseFeeWei: bigint }> {
  const stopHolding = await holdL1BaseFee(rollupSetup, rung.baseFeeWei);
  try {
    await setEthUsdPrice(rollupSetup, feedAnswer(rungEthUsd(rung)));
    const decision = await relayer.waitForDecision(operationId, { after: Date.now() });
    const { baseFeePerGas } = await rollupSetup.context.deployL1ContractsValues.l1Client.getBlock();
    return { decision, baseFeeWei: baseFeePerGas! };
  } finally {
    await stopHolding();
  }
}

export interface LadderRelayer {
  relayer: EthAddress;
  executor: EthAddress;
  store: { getPendingL1Operation(operationId: Hex): Promise<PendingL1Operation | undefined> };
  waitForDecision(operationId: Hex, options: { after: number }): Promise<RelayerDecision>;
}

export interface PreparedOperation {
  operationId: Hex;
  relayerTransactionHash(): Promise<Hex>;
}

export interface LadderFlow {
  name: string;
  token: Address;
  share: bigint;
  subsidy: EthAddress;
  potBalance(): Promise<bigint>;
  prepare(): Promise<PreparedOperation>;
  expectSubsidyBound(relayerTx: RelayerTransaction, ethUsdAnswer: bigint): Promise<void> | void;
}

export async function executeAtRung(
  rollupSetup: RollupSetup,
  relayer: LadderRelayer,
  flow: LadderFlow,
  rung: GasRung,
): Promise<RelayerTransaction> {
  const { operationId, relayerTransactionHash } = await flow.prepare();
  expect(await flow.potBalance()).toBeGreaterThan(RUNG_SUBSIDY_BOUND);

  const { decision, baseFeeWei } = await decideAtRung(rollupSetup, relayer, operationId, rung);
  getLogger().info(`${flow.name} at ${rung.name}: the relayer decided ${decision} at a base fee of ${baseFeeWei} wei`);
  expect(decision).toBe('executed');

  const relayerTx = await readRelayerTransaction(
    rollupSetup.context.deployL1ContractsValues.l1Client,
    await relayerTransactionHash(),
    {
      token: flow.token,
      executor: relayer.executor,
      relayer: relayer.relayer,
      subsidy: flow.subsidy,
    },
  );
  await expectLadderRelayerTransaction(relayer, flow, relayerTx, rungEthUsd(rung));
  return relayerTx;
}

export async function executeAfterRefill(
  rollupSetup: RollupSetup,
  relayer: LadderRelayer,
  flow: LadderFlow,
  rung: GasRung,
  {
    emptyPot,
    refillPot,
  }: {
    emptyPot(): Promise<void>;
    refillPot(): Promise<void>;
  },
): Promise<RelayerTransaction> {
  const { l1Client } = rollupSetup.context.deployL1ContractsValues;
  const { operationId, relayerTransactionHash } = await flow.prepare();
  const relayerAddress = relayer.relayer.toString() as Address;
  const balanceOf = (owner: Address) =>
    l1Client.readContract({ address: flow.token, abi: TestERC20Abi, functionName: 'balanceOf', args: [owner] });

  await emptyPot();
  expect(await flow.potBalance()).toBe(0n);
  const stopHolding = await holdL1BaseFee(rollupSetup, rung.baseFeeWei);
  try {
    const before = {
      balance: await balanceOf(relayerAddress),
      nonce: await l1Client.getTransactionCount({ address: relayerAddress }),
    };
    await setEthUsdPrice(rollupSetup, feedAnswer(rungEthUsd(rung)));
    expect(await relayer.waitForDecision(operationId, { after: Date.now() })).toBe('unprofitable');
    expect(await relayer.store.getPendingL1Operation(operationId)).toMatchObject({
      status: 'pending',
      lastReason: 'unprofitable',
      attempts: 0,
    });
    expect({
      balance: await balanceOf(relayerAddress),
      nonce: await l1Client.getTransactionCount({ address: relayerAddress }),
    }).toEqual(before);

    await refillPot();
    expect(await relayer.waitForDecision(operationId, { after: Date.now() })).toBe('executed');
  } finally {
    await stopHolding();
  }

  const relayerTx = await readRelayerTransaction(l1Client, await relayerTransactionHash(), {
    token: flow.token,
    executor: relayer.executor,
    relayer: relayer.relayer,
    subsidy: flow.subsidy,
  });
  await expectLadderRelayerTransaction(relayer, flow, relayerTx, rungEthUsd(rung));
  return relayerTx;
}

async function expectLadderRelayerTransaction(
  relayer: LadderRelayer,
  flow: LadderFlow,
  relayerTx: RelayerTransaction,
  ethUsd: bigint,
): Promise<void> {
  const ethUsdAnswer = feedAnswer(ethUsd);
  getLogger().info(
    `${flow.name}: executed at base fee ${relayerTx.baseFeePerGas} wei and priority fee ` +
      `${relayerTx.tx.maxPriorityFeePerGas} wei, gas used ${relayerTx.receipt.gasUsed}; payout ${relayerTx.payout} ` +
      `(share ${flow.share}, subsidy ${relayerTx.subsidyPaid}), requiredPayout ${relayerTx.requiredPayout}`,
  );

  expectRelayerTransactionPaysItsGas(relayerTx, relayer.relayer, ethUsdAnswer);
  expect(relayerTx.payout).toBe(flow.share + relayerTx.subsidyPaid);
  expect(relayerTx.subsidyPaid).toBeGreaterThan(0n);
  expect(relayerTx.tx.maxPriorityFeePerGas).toBe(RELAYER_QUIET_PRIORITY_FEE_PER_GAS);

  await flow.expectSubsidyBound(relayerTx, ethUsdAnswer);
}

export function expectExecutedOnTheSubsidy(relayerTx: RelayerTransaction, share: bigint): void {
  expect(share).toBeLessThan(relayerTx.requiredPayout);
  expect(relayerTx.payout).toBe(share + relayerTx.subsidyPaid);
  expect(relayerTx.payout).toBeGreaterThanOrEqual(relayerTx.requiredPayout);
}
