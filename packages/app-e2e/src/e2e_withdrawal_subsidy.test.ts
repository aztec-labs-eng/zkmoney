import { OutboxAbi } from '@aztec-foundation/l1-artifacts/OutboxAbi';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TestERC20Abi } from '@oxide/l1-contracts';

import { WEI_PER_ETH, gasCostInToken } from '@obsidion/app-client/l1_operation_quote.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';
import { StablecoinWithdrawalSubsidyAbi } from '@obsidion/l1-contracts/abis/StablecoinWithdrawalSubsidy.js';
import { type Address, type Hex, getContract, parseEventLogs } from 'viem';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CORNER_RUNG,
  GAS_ROWS,
  type LadderFlow,
  closeGate,
  executeAfterRefill,
  executeAtRung,
  expectExecutedOnTheSubsidy,
  readRootJson,
  rungEthUsd,
} from './test_utils/gas_ladder.js';
import { PINNED_BASE_FEE_TX_FEES, setNextL1BaseFee } from './test_utils/l1/gas.js';
import { waitForL1 } from './test_utils/l1/l1.js';
import type { RelayerTransaction } from './test_utils/l1/relayer_transaction.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { RollupSetup } from './test_utils/rollup/rollup_setup.js';
import {
  type WithdrawalRelayer,
  depositToAlice,
  expectStablecoinWithdrawalSubsidyMetersGas,
  startWithdrawalRelayer,
  withdrawWithBroadcast,
} from './test_utils/withdrawal_relayer.js';

const TIMEOUT = 600_000;

const GWEI = 10n ** 9n;
const TOKEN = 10n ** 18n;
const DEPOSIT_AMOUNT = 1_000n * TOKEN;
const PROVER_TIP = 70n * TOKEN;
const WITHDRAWAL_FEE = TOKEN / 10n;
const FEE_BENEFICIARY = EthAddress.fromString(`0x${'fee'.padStart(40, '0')}`);

const PRODUCTION_PRICING: Record<
  'stablecoinWithdrawalSubsidyStartPriceWei' | 'maxSubsidyPerStablecoinWithdrawal',
  string
> = readRootJson('vendor/oxide/environments/deployments/seeds/v6-prod/bridges/brg-dai-v6.json').policies.pricing;
const START_PRICE_WEI = BigInt(PRODUCTION_PRICING.stablecoinWithdrawalSubsidyStartPriceWei);
const MAX_SUBSIDY = BigInt(PRODUCTION_PRICING.maxSubsidyPerStablecoinWithdrawal);
const WALLET_TIP = TOKEN / 10n;
const SUBSIDY_POT = 10_000n * TOKEN;
const GAS_ROW = GAS_ROWS.daiWithdrawalDai;

describe('e2e_withdrawal_subsidy', () => {
  let rollupSetup: RollupSetup;
  let portal: Portal;
  let broadcaster: BroadcasterContract;
  let relayer: WithdrawalRelayer;
  const logger = getLogger();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await RollupSetup.create();
    const { accounts, wallet, deployL1ContractsValues } = rollupSetup.context;
    portal = await new PortalFactory(rollupSetup).deployPortal({
      subsidyPricing: { withdrawalSubsidyStartPriceWei: START_PRICE_WEI, maxSubsidyPerWithdrawal: MAX_SUBSIDY },
      subsidyBudget: SUBSIDY_POT,
      mintAmount: 2n * DEPOSIT_AMOUNT,
      plainWithdrawalExecutorFee: { fee: WITHDRAWAL_FEE, beneficiary: FEE_BENEFICIARY },
    });
    ({ contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
      from: accounts[0],
    }));
    await rollupSetup.advanceAndProveEpoch();
    await closeGate(rollupSetup);
    relayer = await startWithdrawalRelayer(rollupSetup, portal, broadcaster);
    for (const holder of [relayer.relayer, FEE_BENEFICIARY]) {
      await waitForL1(
        deployL1ContractsValues.l1Client,
        await portal.token.write.mint([holder.toString() as Address, 1n]),
      );
    }

    const subsidy = getContract({
      address: portal.stablecoinWithdrawalExecutor.subsidy.toString() as Address,
      abi: StablecoinWithdrawalSubsidyAbi,
      client: deployL1ContractsValues.l1Client,
    });
    expect(await subsidy.read.$pricing()).toEqual([START_PRICE_WEI, MAX_SUBSIDY]);
    expect(await portal.getPublicTokenBalance(portal.stablecoinWithdrawalExecutor.subsidy)).toBe(SUBSIDY_POT);

    await setNextL1BaseFee(rollupSetup, GWEI, { mine: true });
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  afterEach(() => closeGate(rollupSetup));

  const expectOnlyMessageOfItsEpoch = async (hash: Hex) => {
    const { l1Client, l1ContractAddresses } = rollupSetup.context.deployL1ContractsValues;
    const outbox = l1ContractAddresses.outboxAddress.toString() as Address;
    const receipt = await l1Client.getTransactionReceipt({ hash });
    const consumed = parseEventLogs({ abi: OutboxAbi, eventName: 'MessageConsumed', logs: receipt.logs });
    expect(consumed).toHaveLength(1);
    const { epoch, leafId, numCheckpointsInEpoch } = consumed[0].args;
    const consumedInEpoch = await l1Client.getContractEvents({
      address: outbox,
      abi: OutboxAbi,
      eventName: 'MessageConsumed',
      args: { epoch },
      fromBlock: 0n,
    });
    expect(consumedInEpoch).toHaveLength(1);
    logger.info(
      `Relayer transaction ${hash} consumed the only message of epoch ${epoch}: ${numCheckpointsInEpoch} ` +
        `checkpoints, path length ${leafId.toString(2).length - 1}, gas used ${receipt.gasUsed}`,
    );
  };

  const withdrawalFlow = (name: string): LadderFlow => {
    const { l1Client } = rollupSetup.context.deployL1ContractsValues;
    return {
      name,
      token: portal.token.address,
      share: WALLET_TIP,
      subsidy: portal.stablecoinWithdrawalExecutor.subsidy,
      potBalance: () => portal.getPublicTokenBalance(portal.stablecoinWithdrawalExecutor.subsidy),
      prepare: async () => {
        await rollupSetup.context.cheatCodes.rollup.advanceToNextEpoch();
        const recipient = EthAddress.random();
        await depositToAlice(rollupSetup, portal, DEPOSIT_AMOUNT);
        const { operationId, receipt } = await withdrawWithBroadcast(rollupSetup, portal, broadcaster, {
          l1Recipient: recipient,
          amount: DEPOSIT_AMOUNT,
          processorTip: WALLET_TIP,
          proverTip: PROVER_TIP,
          executor: 'stablecoin',
        });
        await relayer.waitForOperation(operationId, row => row.status === 'waiting');
        await rollupSetup.waitForReceiptProven(receipt);
        return {
          operationId,
          relayerTransactionHash: async () => {
            const [paid] = await l1Client.getContractEvents({
              address: portal.token.address,
              abi: TestERC20Abi,
              eventName: 'Transfer',
              args: { to: recipient.toString() as Address },
              fromBlock: 0n,
            });
            expect(paid.args.value).toBe(DEPOSIT_AMOUNT - WALLET_TIP - PROVER_TIP - WITHDRAWAL_FEE);
            await expectOnlyMessageOfItsEpoch(paid.transactionHash);
            return paid.transactionHash;
          },
        };
      },
      expectSubsidyBound: (relayerTx, ethUsdAnswer) =>
        expectStablecoinWithdrawalSubsidyMetersGas(l1Client, portal, relayerTx, ethUsdAnswer),
    };
  };

  const expectWithinGasRow = (relayerTx: RelayerTransaction) => {
    const { baseFeePerGas, gasToCover, tokenWeiPerEth, payout, subsidyPaid } = relayerTx;
    const txGasPrice = relayerTx.receipt.effectiveGasPrice;

    expect(baseFeePerGas).toBe(CORNER_RUNG.baseFeeWei);
    expect(txGasPrice).toBeGreaterThanOrEqual(baseFeePerGas);
    expect(txGasPrice).toBeLessThanOrEqual(baseFeePerGas + MAX_PRIORITY_FEE_WEI);
    expect(tokenWeiPerEth).toBe(rungEthUsd(CORNER_RUNG) * WEI_PER_ETH);

    expect(gasToCover).toBeLessThanOrEqual(BigInt(GAS_ROW.coverGas));
    expect(payout).toBeGreaterThanOrEqual(gasCostInToken(gasToCover, txGasPrice, tokenWeiPerEth) + 1n);

    expect(subsidyPaid).toBeGreaterThan(0n);
    expect(subsidyPaid).toBeLessThan(MAX_SUBSIDY);
    const tokenWeiPerGas = (txGasPrice - START_PRICE_WEI) * tokenWeiPerEth;
    expect((subsidyPaid * WEI_PER_ETH) % tokenWeiPerGas).toBe(0n);
    const pricedGas = (subsidyPaid * WEI_PER_ETH) / tokenWeiPerGas;
    logger.info(
      `withdrawal at ${CORNER_RUNG.name}: gasToCover ${gasToCover} (coverGas ${GAS_ROW.coverGas}), priced gas ` +
        `${pricedGas}, unpriced gas ${gasToCover - pricedGas} (unpricedGas ${GAS_ROW.unpricedGas})`,
    );
    expect(gasToCover - pricedGas).toBeLessThanOrEqual(BigInt(GAS_ROW.unpricedGas));
  };

  it(
    `withdrawal at ${CORNER_RUNG.name}: a profitable relayer finalizes the withdrawal on the subsidy, within its gas row`,
    async () => {
      const relayerTx = await executeAtRung(rollupSetup, relayer, withdrawalFlow('withdrawal'), CORNER_RUNG);
      expectExecutedOnTheSubsidy(relayerTx, WALLET_TIP);
      expectWithinGasRow(relayerTx);
    },
    TIMEOUT,
  );

  it(
    `withdrawal at ${CORNER_RUNG.name}: the relayer defers on an empty pot and finalizes once the pot is funded`,
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const flow = withdrawalFlow('withdrawal after the pot is funded');
      const relayerTx = await executeAfterRefill(rollupSetup, relayer, flow, CORNER_RUNG, {
        emptyPot: async () => {
          await waitForL1(
            l1Client,
            await l1Client.writeContract({
              address: portal.stablecoinWithdrawalExecutor.subsidy.toString() as Address,
              abi: StablecoinWithdrawalSubsidyAbi,
              functionName: 'defund',
            }),
          );
        },
        refillPot: async () => {
          await waitForL1(
            l1Client,
            await portal.token.write.mint(
              [portal.stablecoinWithdrawalExecutor.subsidy.toString(), SUBSIDY_POT],
              PINNED_BASE_FEE_TX_FEES,
            ),
          );
        },
      });
      expectExecutedOnTheSubsidy(relayerTx, WALLET_TIP);
    },
    TIMEOUT,
  );
});
