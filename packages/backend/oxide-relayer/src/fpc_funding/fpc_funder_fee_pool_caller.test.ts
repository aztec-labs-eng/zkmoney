import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { FPCFunderFeePoolAbi } from '@obsidion/l1-contracts/artifacts.js';
import { SIMULATED_SENDER_BALANCE } from '@obsidion/app-client/l1_operation_quote.js';

import { describe, expect, it, vi } from 'vitest';
import { type Hex, type PublicClient, decodeFunctionData } from 'viem';

import { LogRecorder } from '../log_recorder.js';
import { FpcFunderFeePoolCaller, type FpcFunderFeePoolCallerConfig } from './fpc_funder_fee_pool_caller.js';

const SENDER = EthAddress.random();
const FUNDER = EthAddress.random();
const FUNDABLE = 10n ** 21n;
const GAS_ESTIMATE = 120_000n;

describe('FpcFunderFeePoolCaller', () => {
  it('calls depositAsFeeJuice on the funder itself, with the estimate as the gas limit', async () => {
    const { caller, sendTransaction, estimateGas } = buildCaller();

    await caller.runOnce();

    expect(sendTransaction).toHaveBeenCalledTimes(1);
    const [request] = sendTransaction.mock.calls[0];
    expect(request.to).toBe(FUNDER.toString());
    expect(decodeFunctionData({ abi: FPCFunderFeePoolAbi, data: request.data }).functionName).toBe('depositAsFeeJuice');
    expect(request.gas).toBe(GAS_ESTIMATE);
    expect(estimateGas).toHaveBeenCalledWith(
      expect.objectContaining({ stateOverride: [{ address: SENDER.toString(), balance: SIMULATED_SENDER_BALANCE }] }),
    );
  });

  it('sends nothing while the funder has nothing to fund, and logs it once', async () => {
    const { caller, sendTransaction, estimateGas, recorder } = buildCaller({ fundable: () => 0n });

    await caller.runOnce();
    await caller.runOnce();

    expect(estimateGas).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    const lines = recorder.lines.filter(line => line.event === 'fee_pool_funding_deferred');
    expect(lines.map(line => line.level)).toEqual(['info', 'debug']);
    expect(lines[0].data).toMatchObject({ cause: 'nothing_fundable', funder: FUNDER.toString() });
  });

  it('logs nothing_fundable again after the funder funded', async () => {
    let fundable = 0n;
    const { caller, recorder } = buildCaller({ fundable: () => fundable });

    await caller.runOnce();
    fundable = FUNDABLE;
    await caller.runOnce();
    fundable = 0n;
    await caller.runOnce();

    const lines = recorder.lines.filter(line => line.event === 'fee_pool_funding_deferred');
    expect(lines.map(line => line.level)).toEqual(['info', 'info']);
  });

  it('defers without sending when the estimate reverts, logging at info on every cycle', async () => {
    const { caller, sendTransaction, recorder } = buildCaller({
      estimate: () => Promise.reject(new Error('FPCFunder__BalanceBelowMinimum')),
    });

    await caller.runOnce();
    await caller.runOnce();

    expect(sendTransaction).not.toHaveBeenCalled();
    const lines = recorder.lines.filter(line => line.event === 'fee_pool_funding_deferred');
    expect(lines.map(line => line.level)).toEqual(['info', 'info']);
    expect(lines[0].data).toMatchObject({ cause: 'simulation_reverted' });
  });

  it.each([
    { cap: 0n, sends: 0 },
    { cap: 1n, sends: 1 },
  ])('sends $sends call(s) when the max fee per gas cap is $cap and the price is 1', async ({ cap, sends }) => {
    const { caller, sendTransaction } = buildCaller({ maxFeePerGasCap: cap });

    await caller.runOnce();

    expect(sendTransaction).toHaveBeenCalledTimes(sends);
  });
});

function buildCaller(
  overrides: { fundable?: () => bigint; estimate?: () => Promise<bigint>; maxFeePerGasCap?: bigint } = {},
) {
  const fundable = overrides.fundable ?? (() => FUNDABLE);
  const readContract = vi.fn((args: { functionName: string }) =>
    args.functionName === 'fundableBalance'
      ? Promise.resolve(fundable())
      : Promise.reject(new Error(`unexpected read ${args.functionName}`)),
  );
  const estimateGas = vi.fn((_args: unknown) => (overrides.estimate ?? (() => Promise.resolve(GAS_ESTIMATE)))());
  const sendTransaction = vi.fn((_request: { to: string; data: Hex; gas: bigint }) =>
    Promise.resolve({ txHash: `0x${'11'.repeat(32)}` as Hex, nonce: 0, settled: Promise.resolve() }),
  );
  const client = {
    readContract,
    estimateGas,
    estimateFeesPerGas: vi.fn(() => Promise.resolve({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n })),
  } as unknown as PublicClient;
  const l1TxQueue = {
    address: SENDER.toString(),
    enqueue: (submit: (send: unknown) => Promise<unknown>) => submit(sendTransaction),
    maxFeePerGasCap: overrides.maxFeePerGasCap,
  } as unknown as FpcFunderFeePoolCallerConfig['l1TxQueue'];
  const recorder = new LogRecorder();
  const caller = FpcFunderFeePoolCaller.create({
    funder: FUNDER,
    client,
    l1TxQueue,
    logger: recorder.logger('fpc-funder-fee-pool-caller'),
  });
  return { caller, estimateGas, sendTransaction, recorder };
}
