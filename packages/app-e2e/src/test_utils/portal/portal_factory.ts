import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { Logger } from '@aztec-labs/foundation/log';

import { PortalFactory as BridgePortalFactory } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { ProverSubsidyAbi, TestERC20Abi } from '@oxide/l1-contracts';

import { PlainWithdrawalSubsidyAbi, StablecoinWithdrawalSubsidyAbi } from '@obsidion/l1-contracts/artifacts.js';
import { deployDepositSubsidy, defaultSweepGasCeilings } from '@obsidion/l1-contracts/deploy/deploy_deposit_subsidy.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { deployPlainWithdrawalExecutor } from '@obsidion/l1-contracts/deploy/deploy_plain_withdrawal_executor.js';
import { type SIPAFactories } from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import { deployStablecoinWithdrawalExecutor } from '@obsidion/l1-contracts/deploy/deploy_stablecoin_withdrawal_executor.js';
import { deployStablecoinWithdrawalSubsidy } from '@obsidion/l1-contracts/deploy/deploy_stablecoin_withdrawal_subsidy.js';
import { type GetContractReturnType, type Hex, getContract } from 'viem';

import type { AppRollupRoot } from '../rollup/rollup_setup.js';
import { type Portal, bridgeOf, withPeriphery } from './portal.js';

export interface SubsidyPricing {
  withdrawalSubsidyStartPriceWei?: bigint;
  refundSubsidyStartPriceWei?: bigint;
  maxSubsidyPerWithdrawal?: bigint;
  maxSubsidyPerRefund?: bigint;
  subsidyPerProverClaim?: bigint;
}

const FLOW_WITHDRAWAL = 0;
const REFUND_FLOWS = [1, 2, 3];

async function configureWithdrawalSubsidy(
  l1Client: ExtendedViemWalletClient,
  withdrawalSubsidyAddress: EthAddress,
  token: GetContractReturnType<typeof TestERC20Abi, ExtendedViemWalletClient>,
  pricing: SubsidyPricing,
  budget: bigint,
  logger?: Logger,
): Promise<void> {
  const plainWithdrawalSubsidy = getContract({
    address: withdrawalSubsidyAddress.toString() as Hex,
    abi: PlainWithdrawalSubsidyAbi,
    client: l1Client,
  });
  const send = async (hash: Promise<Hex>): Promise<void> => {
    await l1Client.waitForTransactionReceipt({ hash: await hash });
  };

  await send(
    plainWithdrawalSubsidy.write.setFlowPricing([
      FLOW_WITHDRAWAL,
      {
        startPriceWei: pricing.withdrawalSubsidyStartPriceWei ?? 0n,
        maxSubsidy: pricing.maxSubsidyPerWithdrawal ?? 0n,
      },
    ]),
  );
  for (const flow of REFUND_FLOWS) {
    await send(
      plainWithdrawalSubsidy.write.setFlowPricing([
        flow,
        {
          startPriceWei: pricing.refundSubsidyStartPriceWei ?? 0n,
          maxSubsidy: pricing.maxSubsidyPerRefund ?? 0n,
        },
      ]),
    );
  }
  logger?.info(`Funding withdrawal subsidy ${withdrawalSubsidyAddress} with ${budget}`);
  await send(token.write.mint([withdrawalSubsidyAddress.toString(), budget]));
}

async function configureStablecoinWithdrawalSubsidy(
  l1Client: ExtendedViemWalletClient,
  subsidyAddress: EthAddress,
  token: GetContractReturnType<typeof TestERC20Abi, ExtendedViemWalletClient>,
  pricing: SubsidyPricing,
  budget: bigint,
  logger?: Logger,
): Promise<void> {
  const subsidy = getContract({
    address: subsidyAddress.toString() as Hex,
    abi: StablecoinWithdrawalSubsidyAbi,
    client: l1Client,
  });
  const send = async (hash: Promise<Hex>): Promise<void> => {
    await l1Client.waitForTransactionReceipt({ hash: await hash });
  };
  await send(
    subsidy.write.setPricing([
      {
        startPriceWei: pricing.withdrawalSubsidyStartPriceWei ?? 0n,
        maxSubsidy: pricing.maxSubsidyPerWithdrawal ?? 0n,
      },
    ]),
  );
  logger?.info(`Funding stablecoin withdrawal subsidy ${subsidyAddress} with ${budget}`);
  await send(token.write.mint([subsidyAddress.toString(), budget]));
}

async function configureProverSubsidy(
  l1Client: ExtendedViemWalletClient,
  proverSubsidyAddress: EthAddress,
  token: GetContractReturnType<typeof TestERC20Abi, ExtendedViemWalletClient>,
  pricing: SubsidyPricing,
  budget: bigint,
  logger?: Logger,
): Promise<void> {
  const proverSubsidy = getContract({
    address: proverSubsidyAddress.toString() as Hex,
    abi: ProverSubsidyAbi,
    client: l1Client,
  });
  const send = async (hash: Promise<Hex>): Promise<void> => {
    await l1Client.waitForTransactionReceipt({ hash: await hash });
  };

  await send(proverSubsidy.write.setSubsidy([pricing.subsidyPerProverClaim ?? 0n]));
  logger?.info(`Funding prover subsidy ${proverSubsidyAddress} with ${budget}`);
  await send(token.write.mint([proverSubsidyAddress.toString(), budget]));
}

type BridgePortalOptions = NonNullable<Parameters<BridgePortalFactory['deployPortal']>[0]>;

export class PortalFactory {
  private readonly bridges: BridgePortalFactory;
  private readonly _portals: Portal[] = [];

  constructor(
    public readonly rollupSetup: AppRollupRoot,
    defaultPortalOpts?: ConstructorParameters<typeof BridgePortalFactory>[1],
  ) {
    this.bridges = new BridgePortalFactory(rollupSetup, defaultPortalOpts);
  }

  get portals(): readonly Portal[] {
    return this._portals;
  }

  async deployPortal({
    subsidyPricing,
    subsidyBudget = 0n,
    sipaFactories,
    priceFeed,
    operationExecutor = EthAddress.ZERO,
    plainWithdrawalExecutorFee = { fee: 0n, beneficiary: EthAddress.ZERO },
    version,
    ...bridgeOptions
  }: Omit<BridgePortalOptions, 'version'> & {
    version?: Portal;
    subsidyPricing?: SubsidyPricing;
    subsidyBudget?: bigint;
    sipaFactories?: Partial<SIPAFactories>;
    priceFeed?: EthAddress;
    operationExecutor?: EthAddress;
    plainWithdrawalExecutorFee?: { fee: bigint; beneficiary: EthAddress };
  } = {}): Promise<Portal> {
    const bridge = await this.bridges.deployPortal({ ...bridgeOptions, version: version && bridgeOf(version) });
    const { logger } = this.rollupSetup.context;
    const { l1Client } = this.rollupSetup.context.deployL1ContractsValues;
    const { portal, token, proverSubsidyAddress } = bridge;
    const owner = EthAddress.fromString(l1Client.account.address);

    const subsidyPriceFeed = priceFeed ?? this.rollupSetup.priceFeed;
    const depositSubsidyAddress = await deployDepositSubsidy(
      l1Client,
      owner,
      portal.address,
      operationExecutor,
      subsidyPriceFeed,
      defaultSweepGasCeilings(sipaFactories ?? this.rollupSetup.sipaFactories),
    );
    const { executor: plainWithdrawalExecutorAddress, withdrawalSubsidy: withdrawalSubsidyAddress } =
      await deployPlainWithdrawalExecutor(
        l1Client,
        portal.address,
        plainWithdrawalExecutorFee.fee,
        plainWithdrawalExecutorFee.beneficiary,
        owner,
        subsidyPriceFeed,
      );
    const stablecoinWithdrawalExecutorAddress = await deployStablecoinWithdrawalExecutor(
      l1Client,
      portal.address,
      plainWithdrawalExecutorFee.fee,
      plainWithdrawalExecutorFee.beneficiary,
      subsidyPriceFeed,
    );
    const operationExecutorAddress = operationExecutor.isZero()
      ? await deployOperationExecutor(l1Client)
      : operationExecutor;
    const stablecoinWithdrawalSubsidyAddress = await deployStablecoinWithdrawalSubsidy(
      l1Client,
      owner,
      stablecoinWithdrawalExecutorAddress,
      operationExecutorAddress,
      subsidyPriceFeed,
    );

    if (subsidyPricing) {
      await configureWithdrawalSubsidy(
        l1Client,
        withdrawalSubsidyAddress,
        token,
        subsidyPricing,
        subsidyBudget,
        logger,
      );
      await configureStablecoinWithdrawalSubsidy(
        l1Client,
        stablecoinWithdrawalSubsidyAddress,
        token,
        subsidyPricing,
        subsidyBudget,
        logger,
      );
      await configureProverSubsidy(l1Client, proverSubsidyAddress, token, subsidyPricing, subsidyBudget, logger);
    }

    const portalInstance = withPeriphery(bridge, this.rollupSetup, {
      depositSubsidyAddress,
      withdrawalSubsidyAddress,
      plainWithdrawalExecutor: { address: plainWithdrawalExecutorAddress, fee: plainWithdrawalExecutorFee.fee },
      stablecoinWithdrawalExecutor: {
        address: stablecoinWithdrawalExecutorAddress,
        fee: plainWithdrawalExecutorFee.fee,
        asset: EthAddress.fromString(token.address),
        subsidy: stablecoinWithdrawalSubsidyAddress,
      },
      operationExecutorAddress,
    });
    this._portals.push(portalInstance);
    return portalInstance;
  }
}
