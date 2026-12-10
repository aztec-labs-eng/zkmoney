import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { type Logger, createLogger } from '@aztec-labs/foundation/log';
import { RunningPromise } from '@aztec-labs/foundation/running-promise';

import { FPCFunderFeePoolAbi } from '@obsidion/l1-contracts/artifacts.js';
import { SIMULATED_SENDER_BALANCE } from '@obsidion/app-client/l1_operation_quote.js';

import { type PublicClient, encodeFunctionData } from 'viem';

import { CauseTransitions } from '../cause_transitions.js';
import { type L1TxQueue, type SendL1Tx, type SentL1Tx, isAboveMaxFeePerGas } from '../l1/l1_tx_queue.js';
import { DEFAULT_FPC_FUNDING_POLL_INTERVAL_MS } from './fpc_funder_caller.js';

export interface FpcFunderFeePoolCallerConfig {
  funder: EthAddress;
  client: PublicClient;
  l1TxQueue: Pick<L1TxQueue, 'enqueue' | 'address' | 'maxFeePerGasCap'>;
  pollIntervalMs?: number;
  logger?: Logger;
}

/**
 * Calls an `FPCFunderFeePool` whenever it can fund. The funder pays no bounty, so the relayer pays the gas and
 * runs this caller only with `--allow-unprofitable`. A raced call reverts in the funder, below its fundable minimum.
 */
export class FpcFunderFeePoolCaller {
  private readonly runningPromise: RunningPromise;
  private readonly deferrals = new CauseTransitions();
  private retryNextBatch = false;

  private constructor(
    private readonly config: FpcFunderFeePoolCallerConfig,
    private readonly log: Logger,
    pollIntervalMs: number,
  ) {
    this.runningPromise = new RunningPromise(() => this.runOnce(), this.log, pollIntervalMs);
  }

  static create(config: FpcFunderFeePoolCallerConfig): FpcFunderFeePoolCaller {
    const log = config.logger ?? createLogger('oxide-relayer:fpc-funder-fee-pool-caller');
    return new FpcFunderFeePoolCaller(config, log, config.pollIntervalMs ?? DEFAULT_FPC_FUNDING_POLL_INTERVAL_MS);
  }

  public start(): void {
    if (!this.runningPromise.isRunning()) {
      this.log.info(`Starting FPCFunderFeePool caller (funder ${this.config.funder})`);
      this.runningPromise.start();
    }
  }

  public async stop(): Promise<void> {
    await this.runningPromise.stop();
  }

  /** One poll cycle. Public so tests can drive it without the loop. */
  public async runOnce(): Promise<void> {
    const retry = this.retryNextBatch;
    this.retryNextBatch = false;
    const sent = await this.config.l1TxQueue.enqueue(send => this.prepareAndSubmit(send), { retry });
    if (!sent) {
      return;
    }
    try {
      await sent.settled;
    } catch (error) {
      this.retryNextBatch = true;
      throw error;
    }
  }

  private async prepareAndSubmit(send: SendL1Tx): Promise<SentL1Tx | undefined> {
    const { client, l1TxQueue } = this.config;
    const to = this.config.funder.toString();

    const amount = await client.readContract({
      address: to,
      abi: FPCFunderFeePoolAbi,
      functionName: 'fundableBalance',
    });
    if (amount === 0n) {
      this.defer('nothing_fundable', 'FPCFunderFeePool has nothing to fund; deferring');
      return;
    }

    const data = encodeFunctionData({ abi: FPCFunderFeePoolAbi, functionName: 'depositAsFeeJuice' });
    const account = l1TxQueue.address;
    let gas: bigint;
    try {
      gas = await client.estimateGas({
        account,
        to,
        data,
        blockTag: 'latest',
        // A random key, used when submission is disabled, holds no ETH.
        stateOverride: [{ address: account, balance: SIMULATED_SENDER_BALANCE }],
      });
    } catch (err) {
      // Unexpected unless a race emptied the pool, so it keeps its level on every occurrence. Record the state anyway,
      // so a return to an earlier state logs again.
      this.deferrals.changed(this.deferralKey(), 'simulation_reverted');
      this.log.info('FeePool funding simulation reverted; deferring', {
        event: 'fee_pool_funding_deferred',
        funder: to,
        cause: 'simulation_reverted',
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const price = await client.estimateFeesPerGas();
    if (isAboveMaxFeePerGas(l1TxQueue, price.maxFeePerGas)) {
      this.defer('gas_price_above_max', 'FeePool funding deferred by the max fee per gas', {
        maxFeePerGas: price.maxFeePerGas.toString(),
        maxFeePerGasCap: l1TxQueue.maxFeePerGasCap?.toString(),
      });
      return;
    }

    const sent = await send({ to, data, gas, ...price });
    const { txHash, nonce } = sent;
    this.deferrals.forget(this.deferralKey());
    this.log.info('Submitted FeePool funding call', {
      event: 'fee_pool_funding_submitted',
      funder: to,
      txHash,
      nonce,
      amount: amount.toString(),
      gasLimit: gas.toString(),
    });
    return sent;
  }

  /** Logs a deferral at info when its cause changes, and at debug while the cause holds. */
  private defer(cause: string, message: string, details: Record<string, unknown> = {}): void {
    const write = this.deferrals.changed(this.deferralKey(), cause) ? this.log.info : this.log.debug;
    write.call(this.log, message, {
      event: 'fee_pool_funding_deferred',
      funder: this.config.funder.toString(),
      cause,
      ...details,
    });
  }

  private deferralKey(): string {
    return this.config.funder.toString().toLowerCase();
  }
}
