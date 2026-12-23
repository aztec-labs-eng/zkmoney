import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@oxide/end-to-end/dest/src/aztec_e2e/fixtures/setup.js';
import { MULTI_CALL_3_ADDRESS, deployMulticall3 } from '@aztec-labs/ethereum/contracts';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import type { RegisteredTeeSigner } from '@oxide/oxide-client/types.js';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { SIPAAbi } from '@obsidion/l1-contracts/abis/SIPA.js';
import {
  type BroadcastL1Operation,
  L1OperationCondition,
  computeL1OperationId,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { buildSipaSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import { deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import { type Address, type PublicClient, createPublicClient, getAddress, getContract, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  type DeployedDepositL1,
  buildDepositSweepOperation,
  deployDepositL1,
  depositToken,
  findSweepReceipts,
  prepareSipa as prepareSipaFor,
} from './test_utils/deposit/deposit_l1.js';
import { FLOOR_CLEARING_ETH_USD, setEthUsdPrice } from './test_utils/l1/gas.js';
import { expectContractCode, expectNoContractCode, getL1PrivateKey, waitForL1 } from './test_utils/l1/l1.js';
import { RelayerHarness, relayerDeploymentAt } from './test_utils/relayer_harness.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;
const TOKEN_MINT_AMOUNT = 10n * 10n ** 18n;
const DEPOSIT_AMOUNT = 10n ** 18n;
const RELAYER_PRIVATE_KEY_ENV_VAR = 'OXIDE_E2E_RELAYER_PRIVATE_KEY';

// TODO(benesjan): rename this test - it being relayed as l1 operation is no longer relevant as it's the only flow
describe('e2e_deposit_l1_operation_relayer', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);
  const relayerAddress = privateKeyToAccount(relayerPrivateKey).address;

  let rollupSetup: LightRollupSetup;
  let l1Client: ExtendedViemWalletClient;
  let readL1RpcUrl: string;
  let l1: DeployedDepositL1;
  let broadcaster: BroadcasterContract;
  let recipient: AztecAddress;
  let recoveryCommitment: Fr;
  let rollupVersion: bigint;
  let l1PublicClient: PublicClient;
  let token: ReturnType<typeof depositToken>;
  let relayer: RelayerHarness;
  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    const { accounts, deployL1ContractsValues, wallet } = rollupSetup.context;
    const { l1ContractAddresses } = deployL1ContractsValues;
    rollupVersion = BigInt(deployL1ContractsValues.rollupVersion);
    l1Client = deployL1ContractsValues.l1Client;
    readL1RpcUrl = getL1RpcUrl(rollupSetup);
    l1PublicClient = createPublicClient({ chain: foundry, transport: http(readL1RpcUrl), ccipRead: false });
    recipient = accounts[1];
    recoveryCommitment = deriveRecoveryCommitment(Fr.random(), EthAddress.fromString(l1Client.account.address));

    await deployMulticall3(l1Client, logger);
    await expectContractCode(l1Client, MULTI_CALL_3_ADDRESS as Address);

    broadcaster = (await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({ from: accounts[0] }))
      .contract;

    l1 = await deployDepositL1(l1Client, {
      l1RpcUrl: readL1RpcUrl,
      broadcaster: broadcaster.address.toField(),
      aztec: {
        registry: l1ContractAddresses.registryAddress.toString() as Address,
        rollupVersion,
      },
      mintAmount: TOKEN_MINT_AMOUNT,
    });
    token = depositToken(l1Client, l1.token);

    // The production sweep tip clears the relayer's floor at this price.
    await setEthUsdPrice(rollupSetup, FLOOR_CLEARING_ETH_USD);
    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-relayer-deposit-l1-op-e2e-',
      relayerPrivateKey,
      deployment: relayerDeploymentAt(l1.portal, rollupSetup, {
        token: l1.token,
        nameRegistry: l1.nameRegistry,
        accountMetadataRegistry: l1.accountMetadataRegistry,
        depositSIPAFactory: l1.depositSIPAFactory,
        broadcaster: broadcaster.address.toString(),
        operationExecutor: l1.operationExecutor,
      }),
      // Real TeeSigner is needed only for withdrawals so we just pass in a mock.
      teeSigner: {} as RegisteredTeeSigner,
      config: {
        readL1RpcUrl,
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['l1-operations'],
        signer: { backend: 'env', privateKeyEnvVar: RELAYER_PRIVATE_KEY_ENV_VAR },
        disableSubmission: false,
        // The production profit policy: the sweep tip has to cover the relayer's own gas.
        allowUnprofitable: false,
        l1OperationsPollIntervalMs: 2_000,
        l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
      },
    });
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  const prepareSipa = () => prepareSipaFor(l1PublicClient, l1, { recipient, recoveryCommitment });

  /** Funds a SIPA the way a sender does. */
  const fundSipa = async (sipa: Address) =>
    await waitForL1(l1Client, await token.write.transfer([sipa, DEPOSIT_AMOUNT]));

  /** Broadcasts a sweep and waits until the relayer executes it. */
  const relaySweep = async (operation: BroadcastL1Operation) => {
    await broadcastL1Operation(broadcaster, operation).send({ from: recipient });
    await relayer.waitForOperation(computeL1OperationId(operation), row => row.status === 'executed');
  };

  /** The tip that a sweep of `sipa` pays. The deposit row of the forwarding table gives it. */
  const readSweepTip = async (sipa: Address) => {
    const [, tip] = await getContract({ address: sipa, abi: SIPAAbi, client: l1Client }).read.route([l1.token]);
    return tip;
  };

  it(
    'sweeps a broadcast SIPA through the executor and pays the relayer the sweep tip',
    async () => {
      const { sipa, intentHash, intentData } = await prepareSipa();
      await expectNoContractCode(l1Client, sipa);
      await fundSipa(sipa);

      const operation = buildDepositSweepOperation(l1, { sipa, intentHash, intentData }, { recoveryCommitment });
      await broadcastL1Operation(broadcaster, operation).send({ from: recipient });

      const discovered = await relayer.waitForOperation(computeL1OperationId(operation));
      expect(getAddress(discovered.target.toString())).toBe(getAddress(MULTI_CALL_3_ADDRESS));
      expect(discovered.payoutToken.toString().toLowerCase()).toBe(l1.token.toLowerCase());
      await relayer.waitForOperation(discovered.operationId, row => row.status === 'executed');

      const [receipt] = await findSweepReceipts(l1Client, l1.token, sipa);
      expect(receipt).toBeDefined();
      // The relayer called the executor, and the executor called Multicall3.
      expect(receipt.to?.toLowerCase()).toBe(l1.operationExecutor.toLowerCase());
      expect(receipt.from.toLowerCase()).toBe(relayerAddress.toLowerCase());
      await expectContractCode(l1Client, sipa);
      expect(await token.read.balanceOf([sipa])).toBe(0n);
      expect(await token.read.balanceOf([l1.operationExecutor])).toBe(0n);

      // The sweep tip reached the relayer through the executor, and the rest of the deposit reached the portal.
      const sweepTip = await readSweepTip(sipa);
      expect(await token.read.balanceOf([relayerAddress])).toBe(sweepTip);
      expect(await token.read.balanceOf([l1.portal])).toBe(DEPOSIT_AMOUNT - sweepTip);

      await retryUntil(
        async () => {
          relayer.assertHealthy();
          return (await relayer.store.listPendingL1Operations()).length === 0 ? true : undefined;
        },
        'pending L1 operation cleanup',
        120,
        1,
      );
    },
    TIMEOUT,
  );

  it(
    'resweeps a later deposit into a swept SIPA',
    async () => {
      const { sipa, intentHash, intentData } = await prepareSipa();
      await fundSipa(sipa);
      await relaySweep(buildDepositSweepOperation(l1, { sipa, intentHash, intentData }, { recoveryCommitment }));
      const before = {
        relayer: await token.read.balanceOf([relayerAddress]),
        portal: await token.read.balanceOf([l1.portal]),
      };

      await fundSipa(sipa);
      // The SIPA has code, so the operation calls its `sweep` directly.
      await relaySweep(
        buildSipaSweepOperation({
          sipa,
          sweepArgs: { token: l1.token, relayer: l1.operationExecutor, intentData, proofs: '0x' },
          payoutToken: l1.token,
          condition: L1OperationCondition.immediate(),
        }),
      );

      expect(await findSweepReceipts(l1Client, l1.token, sipa)).toHaveLength(2);
      expect(await token.read.balanceOf([sipa])).toBe(0n);
      const sweepTip = await readSweepTip(sipa);
      expect((await token.read.balanceOf([relayerAddress])) - before.relayer).toBe(sweepTip);
      expect((await token.read.balanceOf([l1.portal])) - before.portal).toBe(DEPOSIT_AMOUNT - sweepTip);
    },
    TIMEOUT,
  );
});
