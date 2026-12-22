import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { L1_DIRECT_WRITE_ACCOUNT_INDEX } from '@aztec-labs/end-to-end/fixtures/fixtures.js';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { MULTI_CALL_3_ADDRESS, deployMulticall3 } from '@aztec-labs/ethereum/contracts';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import type { RegisteredTeeSigner } from '@oxide/oxide-client/types.js';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { WEI_PER_ETH, gasCostInToken } from '@obsidion/app-client/l1_operation_quote.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';
import { DepositSubsidyAbi } from '@obsidion/l1-contracts/abis/DepositSubsidy.js';
import { setSweepGasCeiling } from '@obsidion/l1-contracts/deploy/deploy_deposit_subsidy.js';
import { type ForwardingTableFactoryFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import {
  type BroadcastL1Operation,
  L1OperationCondition,
  computeL1OperationId,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { updateRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import {
  buildSipaDeployAndSweepOperation,
  buildSipaSweepOperation,
} from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import { deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import { type Address, type Hex, type PublicClient, bytesToHex, createPublicClient, http, parseGwei } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  type DeployedDepositL1,
  deployDepositL1,
  deployIdentityL1,
  depositToken,
  findSweepReceipts,
  prepareSipa,
} from '../test_utils/deposit/deposit_l1.js';
import {
  DomainNonces,
  type IdentityContracts,
  prepareRegistrationSipa,
} from '../test_utils/deposit/identity_sweeps.js';
import {
  CORNER_RUNG,
  FIVE_GWEI_RUNG,
  GAS_ROWS,
  type GasRung,
  type LadderFlow,
  type LadderRelayer,
  RUNG_SUBSIDY_BOUND,
  closeGate,
  executeAfterRefill,
  executeAtRung,
  expectExecutedOnTheSubsidy,
  readRootJson,
  rungEthUsd,
} from '../test_utils/gas_ladder.js';
import { PINNED_BASE_FEE_TX_FEES } from '../test_utils/l1/gas.js';
import { expectContractCode, getL1PrivateKey, waitForL1 } from '../test_utils/l1/l1.js';
import { type RelayerTransaction, gasCostOf } from '../test_utils/l1/relayer_transaction.js';
import { RelayerHarness, relayerDeploymentAt } from '../test_utils/relayer_harness.js';
import { RollupSetup } from '../test_utils/rollup/rollup_setup.js';

const TIMEOUT = 600_000;
const TOKEN = 10n ** 18n;
const DEPOSIT_AMOUNT = 2n * TOKEN;

const PRODUCTION_POLICY: Record<'targetRelayerProfit' | 'maxSubsidyPerOperation' | 'minCreditedAmount', string> =
  readRootJson('packages/tooling/l1-deployer/environments/deployments/seeds/v6-prod/name-cores/nc-v6.json').deployment
    .depositConfigs.dai;
const SUBSIDY = {
  targetRelayerProfit: BigInt(PRODUCTION_POLICY.targetRelayerProfit),
  maxSubsidyPerOperation: BigInt(PRODUCTION_POLICY.maxSubsidyPerOperation),
  minCreditedAmount: BigInt(PRODUCTION_POLICY.minCreditedAmount),
};
const SUBSIDY_POT = 10_000n * TOKEN;

type SeedFactoryFees = Record<'sweepTip' | 'beneficiaryFee', string>;
const PRODUCTION_SWEEP_FEES: Record<'deposit' | 'registration', { dai: SeedFactoryFees }> = readRootJson(
  'packages/tooling/l1-deployer/environments/deployments/seeds/v6-prod/name-cores/nc-v6.json',
).deployment.sweepFees;
const PRODUCTION_DAI_ROW: Record<'deposit' | 'registration', SeedFactoryFees> = {
  deposit: PRODUCTION_SWEEP_FEES.deposit.dai,
  registration: PRODUCTION_SWEEP_FEES.registration.dai,
};
const productionFees = (sipaFactory: Address, fees: SeedFactoryFees): ForwardingTableFactoryFees => ({
  sipaFactory,
  sweepTip: BigInt(fees.sweepTip),
  beneficiaryFee: BigInt(fees.beneficiaryFee),
});
const tableFees = (factories: { depositSIPAFactory: Address; registrationSIPAFactory: Address }) => [
  productionFees(factories.depositSIPAFactory, PRODUCTION_DAI_ROW.deposit),
  productionFees(factories.registrationSIPAFactory, PRODUCTION_DAI_ROW.registration),
];
const sweepTipOf = (kind: 'deposit' | 'registration'): bigint => BigInt(PRODUCTION_DAI_ROW[kind].sweepTip);

const TWO_GWEI_RUNG: GasRung = { name: '2 gwei', baseFeeWei: parseGwei('2') };
const SEED_CEILINGS: Record<'deposit' | 'registration' | 'add_passkey', string> = readRootJson(
  'packages/tooling/l1-deployer/environments/deployments/seeds/v6-prod/name-cores/nc-v6.json',
).deployment.sweepGasCeilings;
const productionCeilings = (factories: [keyof typeof SEED_CEILINGS, Address][]) =>
  factories.map(([kind, sipaFactory]) => ({ sipaFactory, gas: BigInt(SEED_CEILINGS[kind]) }));
const REGISTRATION_TERMS = {
  min: 95n * 10n ** 17n,
  fee: 5n * TOKEN,
};
const REGISTRATION_DEPOSIT = REGISTRATION_TERMS.min + REGISTRATION_TERMS.fee + TOKEN;
const RELAYER_PRIVATE_KEY_ENV_VAR = 'OXIDE_E2E_RELAYER_PRIVATE_KEY';

type SweepFlow = 'deposit, first sweep' | 'deposit, resweep' | 'registration';
const SHARES: Record<SweepFlow, bigint> = {
  'deposit, first sweep': sweepTipOf('deposit'),
  'deposit, resweep': sweepTipOf('deposit'),
  registration: sweepTipOf('registration'),
};
function profitOf(flow: SweepFlow): bigint {
  return SUBSIDY.targetRelayerProfit < SHARES[flow] ? SUBSIDY.targetRelayerProfit : SHARES[flow];
}
const CASES: { flow: SweepFlow; row: string; rung: GasRung }[] = [
  { flow: 'deposit, first sweep', row: 'daiDepositFirstSweep', rung: CORNER_RUNG },
  { flow: 'deposit, resweep', row: 'daiDepositResweep', rung: CORNER_RUNG },
  { flow: 'registration', row: 'daiRegistrationFirstSweep', rung: TWO_GWEI_RUNG },
];
const FUNDING: Record<SweepFlow, bigint> = {
  'deposit, first sweep': DEPOSIT_AMOUNT,
  'deposit, resweep': 2n * DEPOSIT_AMOUNT,
  registration: REGISTRATION_DEPOSIT,
};

describe('e2e_deposit_subsidy/sweeps', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);
  const relayerAddress = EthAddress.fromString(privateKeyToAccount(relayerPrivateKey).address);
  const domainOwner = privateKeyToAccount(getL1PrivateKey(L1_DIRECT_WRITE_ACCOUNT_INDEX));
  const domainNonces = new DomainNonces();

  let rollupSetup: RollupSetup;
  let l1Client: ExtendedViemWalletClient;
  let l1PublicClient: PublicClient;
  let l1: DeployedDepositL1;
  let identityContracts: IdentityContracts;
  let broadcaster: BroadcasterContract;
  let recipient: AztecAddress;
  let recoveryCommitment: Fr;
  let rollupVersion: bigint;
  let token: ReturnType<typeof depositToken>;
  let relayer: RelayerHarness;
  let ladderRelayer: LadderRelayer;
  let sweptSipa: { sipa: Address; intentData: Hex };
  let registrations = 0;

  const mintAmount = CASES.reduce((sum, { flow }) => sum + FUNDING[flow], 0n) + FUNDING['deposit, first sweep'];

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  const newDepositSipa = async () => {
    const { sipa, intentHash, intentData } = await prepareSipa(l1PublicClient, l1, { recipient, recoveryCommitment });
    const deployArgs = { intentHash, recoveryCommitment: recoveryCommitment.toString() as Hex, resweepable: true };
    return { sipa, intentData, deployArgs };
  };

  const sweepArgsFor = (intentData: Hex, relayerArg: Address) => ({
    token: l1.token,
    relayer: relayerArg,
    intentData,
    proofs: '0x' as Hex,
  });

  const seedSweptSipa = async () => {
    const { sipa, intentData, deployArgs } = await newDepositSipa();
    await waitForL1(l1Client, await token.write.transfer([sipa, DEPOSIT_AMOUNT]));
    const firstSweep = buildSipaDeployAndSweepOperation({
      sipa,
      sipaFactory: l1.depositSIPAFactory,
      deployArgs,
      sweepArgs: sweepArgsFor(intentData, l1Client.account.address),
      depositSubsidy: l1.depositSubsidy,
      payoutToken: l1.token,
      condition: L1OperationCondition.immediate(),
    });
    await waitForL1(
      l1Client,
      await l1Client.sendTransaction({ to: l1.depositSubsidy, data: bytesToHex(firstSweep.calldata) }),
    );
    await expectContractCode(l1Client, sipa);
    expect(await token.read.balanceOf([sipa])).toBe(0n);
    return { sipa, intentData };
  };

  const prepareSweep = async (flow: SweepFlow): Promise<{ sipa: Address; operation: BroadcastL1Operation }> => {
    const subsidyAndPayout = {
      depositSubsidy: l1.depositSubsidy,
      payoutToken: l1.token,
      condition: L1OperationCondition.immediate(),
    };
    switch (flow) {
      case 'deposit, first sweep': {
        const { sipa, intentData, deployArgs } = await newDepositSipa();
        await waitForL1(l1Client, await token.write.transfer([sipa, DEPOSIT_AMOUNT]));
        const operation = buildSipaDeployAndSweepOperation({
          sipa,
          sipaFactory: l1.depositSIPAFactory,
          deployArgs,
          sweepArgs: sweepArgsFor(intentData, l1.operationExecutor),
          ...subsidyAndPayout,
        });
        return { sipa, operation };
      }
      case 'deposit, resweep': {
        const { sipa, intentData } = sweptSipa;
        await waitForL1(l1Client, await token.write.transfer([sipa, DEPOSIT_AMOUNT]));
        const operation = buildSipaSweepOperation({
          sipa,
          sweepArgs: sweepArgsFor(intentData, l1.operationExecutor),
          ...subsidyAndPayout,
        });
        return { sipa, operation };
      }
      case 'registration': {
        const registration = await prepareRegistrationSipa(l1PublicClient, {
          chainId: l1Client.chain.id,
          contracts: identityContracts,
          domainOwner,
          nonce: domainNonces.take(),
          resolverOperator: l1.resolverOperator,
          depositSubsidy: l1.depositSubsidy,
          operationExecutor: l1.operationExecutor,
          token: l1.token,
          recoveryCommitment,
          rollupVersion,
          recipient,
          name: `ladder-registration-${registrations++}.oxide.eth`,
          fee: REGISTRATION_TERMS.fee,
        });
        await waitForL1(l1Client, await token.write.transfer([registration.sipa, REGISTRATION_DEPOSIT]));
        return { sipa: registration.sipa, operation: registration.operation };
      }
    }
  };

  const sweepFlow = (flow: SweepFlow): LadderFlow => ({
    name: flow,
    token: l1.token,
    share: SHARES[flow],
    subsidy: EthAddress.fromString(l1.depositSubsidy),
    potBalance: () => token.read.balanceOf([l1.depositSubsidy]),
    prepare: async () => {
      const { sipa, operation } = await prepareSweep(flow);
      const operationId = computeL1OperationId(operation);
      await broadcastL1Operation(broadcaster, operation).send({ from: recipient });
      await relayer.waitForOperation(operationId);
      return {
        operationId,
        relayerTransactionHash: async () => {
          const receipts = (await findSweepReceipts(l1Client, l1.token, sipa)).filter(
            ({ from }) => from.toLowerCase() === relayerAddress.toString().toLowerCase(),
          );
          expect(receipts).toHaveLength(1);
          return receipts[0].transactionHash;
        },
      };
    },
    expectSubsidyBound: (relayerTx, ethUsdAnswer) => {
      const share = SHARES[flow];
      const cost = gasCostOf(relayerTx, ethUsdAnswer) + profitOf(flow);
      expect(relayerTx.subsidyPaid).toBeLessThanOrEqual(cost > share ? cost - share : 0n);
    },
  });

  const expectWithinGasRow = ({ flow, row: rowName, rung }: (typeof CASES)[number], relayerTx: RelayerTransaction) => {
    const row = GAS_ROWS[rowName];
    const { baseFeePerGas, gasToCover, tokenWeiPerEth, payout, subsidyPaid } = relayerTx;
    const txGasPrice = relayerTx.receipt.effectiveGasPrice;

    expect(baseFeePerGas).toBe(rung.baseFeeWei);
    expect(txGasPrice).toBeGreaterThanOrEqual(baseFeePerGas);
    expect(txGasPrice).toBeLessThanOrEqual(baseFeePerGas + MAX_PRIORITY_FEE_WEI);
    expect(tokenWeiPerEth).toBe(rungEthUsd(rung) * WEI_PER_ETH);

    expect(gasToCover).toBeLessThanOrEqual(BigInt(row.coverGas));
    expect(payout).toBeGreaterThanOrEqual(gasCostInToken(gasToCover, txGasPrice, tokenWeiPerEth) + 1n);

    expect(subsidyPaid).toBeGreaterThan(0n);
    expect(subsidyPaid).toBeLessThan(SUBSIDY.maxSubsidyPerOperation);
    const subsidyGasPrice =
      txGasPrice < baseFeePerGas + MAX_PRIORITY_FEE_WEI ? txGasPrice : baseFeePerGas + MAX_PRIORITY_FEE_WEI;
    const gasCost = subsidyPaid + SHARES[flow] - profitOf(flow);
    const tokenWeiPerGas = subsidyGasPrice * tokenWeiPerEth;
    expect((gasCost * WEI_PER_ETH) % tokenWeiPerGas).toBe(0n);
    const pricedGas = (gasCost * WEI_PER_ETH) / tokenWeiPerGas;
    logger.info(
      `${flow} at ${rung.name}: gasToCover ${gasToCover} (coverGas ${row.coverGas}), priced gas ${pricedGas}, ` +
        `unpriced gas ${gasToCover - pricedGas} (unpricedGas ${row.unpricedGas})`,
    );
    expect(gasToCover - pricedGas).toBeLessThanOrEqual(BigInt(row.unpricedGas));
  };

  beforeAll(async () => {
    rollupSetup = await RollupSetup.create({ mode: 'pipelined' });
    const { accounts, deployL1ContractsValues, wallet } = rollupSetup.context;
    rollupVersion = BigInt(deployL1ContractsValues.rollupVersion);
    l1Client = deployL1ContractsValues.l1Client;
    expect(domainOwner.address).toBe(l1Client.account.address);
    const readL1RpcUrl = getL1RpcUrl(rollupSetup);
    l1PublicClient = createPublicClient({ chain: l1Client.chain, transport: http(readL1RpcUrl), ccipRead: false });
    recipient = accounts[1];
    recoveryCommitment = deriveRecoveryCommitment(Fr.random(), EthAddress.fromString(l1Client.account.address));

    await deployMulticall3(l1Client, logger);
    await expectContractCode(l1Client, MULTI_CALL_3_ADDRESS as Address);
    broadcaster = (await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({ from: accounts[0] }))
      .contract;

    l1 = await deployDepositL1(l1Client, {
      l1RpcUrl: readL1RpcUrl,
      broadcaster: broadcaster.address.toField(),
      priceFeed: rollupSetup.priceFeed,
      aztec: {
        registry: deployL1ContractsValues.l1ContractAddresses.registryAddress.toString() as Address,
        rollupVersion,
      },
      mintAmount,
      subsidy: SUBSIDY,
      subsidyBudget: SUBSIDY_POT,
      forwardingTableFees: tableFees,
    });
    token = depositToken(l1Client, l1.token);
    await waitForL1(l1Client, await token.write.mint([l1.portal, DEPOSIT_AMOUNT]));
    const identity = await deployIdentityL1(l1Client, l1PublicClient, l1, { terms: REGISTRATION_TERMS });
    for (const ceiling of productionCeilings([
      ['deposit', l1.depositSIPAFactory],
      ['registration', l1.registrationSIPAFactory],
      ['add_passkey', identity.addPasskeySIPAFactory],
    ])) {
      await setSweepGasCeiling(l1Client, l1PublicClient, l1.depositSubsidy, ceiling);
    }
    identityContracts = {
      nameRegistry: l1.nameRegistry,
      accountMetadataRegistry: l1.accountMetadataRegistry,
      registrationSIPAFactory: l1.registrationSIPAFactory,
      accountFactory: identity.accountFactory,
    };

    sweptSipa = await seedSweptSipa();
    await updateRegistrationController(l1Client, l1PublicClient, l1.nameRegistry, identity.registrationController);
    expect(await token.read.balanceOf([l1.depositSubsidy])).toBeGreaterThan(
      BigInt(CASES.length + 1) * RUNG_SUBSIDY_BOUND,
    );

    await closeGate(rollupSetup);
    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-relayer-deposit-economics-e2e-',
      relayerPrivateKey,
      deployment: relayerDeploymentAt(l1.portal, rollupSetup, {
        token: l1.token,
        nameRegistry: l1.nameRegistry,
        accountMetadataRegistry: l1.accountMetadataRegistry,
        depositSIPAFactory: l1.depositSIPAFactory,
        broadcaster: broadcaster.address.toString(),
        depositSubsidy: l1.depositSubsidy,
        operationExecutor: l1.operationExecutor,
      }),
      teeSigner: {} as RegisteredTeeSigner,
      config: {
        readL1RpcUrl,
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['l1-operations'],
        signer: { backend: 'env', privateKeyEnvVar: RELAYER_PRIVATE_KEY_ENV_VAR },
        disableSubmission: false,
        allowUnprofitable: false,
        l1OperationsPollIntervalMs: 2_000,
        l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
      },
    });
    ladderRelayer = {
      relayer: relayerAddress,
      executor: EthAddress.fromString(l1.operationExecutor),
      store: relayer.store,
      waitForDecision: (operationId, options) => relayer.waitForDecision(operationId, options),
    };
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  afterEach(() => closeGate(rollupSetup));

  it.each(CASES)(
    '$flow at $rung.name: a profitable relayer executes the sweep on the subsidy, within its gas row',
    async testCase => {
      const relayerTx = await executeAtRung(rollupSetup, ladderRelayer, sweepFlow(testCase.flow), testCase.rung);
      expectExecutedOnTheSubsidy(relayerTx, SHARES[testCase.flow]);
      expectWithinGasRow(testCase, relayerTx);
    },
    TIMEOUT,
  );

  it(
    `deposit, first sweep at ${FIVE_GWEI_RUNG.name}: the relayer defers on an empty pot and executes once the pot is funded`,
    async () => {
      const pot = await token.read.balanceOf([l1.depositSubsidy]);
      const relayerTx = await executeAfterRefill(
        rollupSetup,
        ladderRelayer,
        sweepFlow('deposit, first sweep'),
        FIVE_GWEI_RUNG,
        {
          emptyPot: async () => {
            await waitForL1(
              l1Client,
              await l1Client.writeContract({
                address: l1.depositSubsidy,
                abi: DepositSubsidyAbi,
                functionName: 'defund',
              }),
            );
          },
          refillPot: async () => {
            await waitForL1(l1Client, await token.write.transfer([l1.depositSubsidy, pot], PINNED_BASE_FEE_TX_FEES));
          },
        },
      );
      expectExecutedOnTheSubsidy(relayerTx, SHARES['deposit, first sweep']);
    },
    TIMEOUT,
  );
});
