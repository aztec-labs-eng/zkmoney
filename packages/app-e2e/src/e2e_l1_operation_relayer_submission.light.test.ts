import { TestERC20Abi } from '@aztec-foundation/l1-artifacts/TestERC20Abi';
import { TestERC20Bytecode } from '@aztec-foundation/l1-artifacts/TestERC20Bytecode';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { sleep } from '@aztec-labs/foundation/sleep';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import type { RegisteredTeeSigner } from '@oxide/oxide-client/types.js';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import {
  MockCatchingOperationAbi,
  MockCatchingOperationBytecode,
} from '@obsidion/l1-contracts/abis/MockCatchingOperation.js';
import { MockOperationAbi, MockOperationBytecode } from '@obsidion/l1-contracts/abis/MockOperation.js';
import { MockPortalAbi, MockPortalBytecode } from '@obsidion/l1-contracts/abis/MockPortal.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { L1OperationCondition, computeL1OperationId } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import { type Address, type Hex, encodeFunctionData, getContract } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { deploy, getL1PrivateKey, waitForL1 } from './test_utils/l1/l1.js';
import { RelayerHarness, relayerDeploymentAt } from './test_utils/relayer_harness.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;
const L1_OPERATIONS_POLL_INTERVAL_MS = 5_000;
const REWARD = 100n * 10n ** 18n;
const CATCHING_OPERATION_WORK_ROUNDS = 32_000n;
const SDN_LISTED_ADDRESS: Address = '0x098B716B8Aaf21512996dC57EB0615e2383E2f96';

describe('e2e_l1_operation_relayer_submission', () => {
  let rollupSetup: LightRollupSetup;
  let broadcaster: BroadcasterContract;
  let token: Address;
  let portal: Address;
  let executor: Address;
  let relayerAddress: Address;
  let relayer: RelayerHarness;
  const relayerPrivateKey = getL1PrivateKey(9);
  const logger = getLogger();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    const { accounts, deployL1ContractsValues, wallet } = rollupSetup.context;
    const { l1Client, rollupVersion } = deployL1ContractsValues;

    ({ contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
      from: accounts[0],
    }));

    token = await deploy(l1Client, TestERC20Abi, TestERC20Bytecode, [
      'Oxide E2E USD',
      'oUSD',
      l1Client.account.address,
    ]);
    executor = (await deployOperationExecutor(l1Client)).toString() as Address;
    portal = await deploy(l1Client, MockPortalAbi, MockPortalBytecode, [token, BigInt(rollupVersion)]);
    relayerAddress = privateKeyToAccount(relayerPrivateKey).address;

    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-relayer-l1-op-e2e-',
      relayerPrivateKey,
      deployment: relayerDeploymentAt(portal, rollupSetup, {
        token,
        broadcaster: broadcaster.address.toString(),
        operationExecutor: executor,
      }),
      teeSigner: {} as RegisteredTeeSigner,
      config: {
        readL1RpcUrl: getL1RpcUrl(rollupSetup),
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['l1-operations'],
        signer: { backend: 'env', privateKeyEnvVar: 'OXIDE_E2E_RELAYER_PRIVATE_KEY' },
        disableSubmission: false,
        allowUnprofitable: false,
        l1OperationsPollIntervalMs: L1_OPERATIONS_POLL_INTERVAL_MS,
        l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
      },
    });
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  async function deployOperation(payoutToken: Address = token, reward: bigint = REWARD): Promise<Address> {
    const { l1Client } = rollupSetup.context.deployL1ContractsValues;
    const operation = await deploy(l1Client, MockOperationAbi, MockOperationBytecode, [payoutToken, reward]);
    const tokenContract = getContract({ address: payoutToken, abi: TestERC20Abi, client: l1Client });
    await waitForL1(l1Client, await tokenContract.write.mint([operation, reward]));
    return operation;
  }

  async function broadcast(
    target: Address,
    calldata: Buffer,
    condition: L1OperationCondition = L1OperationCondition.immediate(),
    payoutToken: Address = token,
  ): Promise<Hex> {
    const { accounts } = rollupSetup.context;
    const operation = {
      target: EthAddress.fromString(target),
      payoutToken: EthAddress.fromString(payoutToken),
      calldata,
      condition,
    };
    const { receipt } = await broadcastL1Operation(broadcaster, operation).send({ from: accounts[0] });
    logger.info(`L1 operation broadcast mined in L2 block ${receipt.blockNumber} (${receipt.txHash})`);
    return computeL1OperationId(operation);
  }

  function readExecuted(operation: Address): Promise<boolean> {
    const { l1Client } = rollupSetup.context.deployL1ContractsValues;
    return getContract({ address: operation, abi: MockOperationAbi, client: l1Client }).read.executed();
  }

  it(
    'discovers a broadcast L1 operation and executes it through the OperationExecutor',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deployOperation();
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const operationId = await broadcast(operation, runCalldata);

      const discovered = await relayer.waitForOperation(operationId);
      expect(discovered.target.equals(EthAddress.fromString(operation))).toBe(true);
      expect(discovered.payoutToken.equals(EthAddress.fromString(token))).toBe(true);
      expect(discovered.calldata.equals(runCalldata)).toBe(true);

      await relayer.waitForOperation(operationId, row => row.status === 'executed');

      const tokenContract = getContract({ address: token, abi: TestERC20Abi, client: l1Client });
      expect(await tokenContract.read.balanceOf([relayerAddress])).toBe(REWARD);
      expect(await tokenContract.read.balanceOf([executor])).toBe(0n);
      expect(await tokenContract.read.balanceOf([operation])).toBe(0n);
      expect(await readExecuted(operation)).toBe(true);
      logger.info(`L1 operation executed; relayer ${relayerAddress} earned ${REWARD}`);
    },
    TIMEOUT,
  );

  it(
    'holds a balance-condition operation until its recipient is funded, then executes it',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deploy(l1Client, MockOperationAbi, MockOperationBytecode, [token, REWARD]);
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const operationId = await broadcast(
        operation,
        runCalldata,
        L1OperationCondition.balance(EthAddress.fromString(token), EthAddress.fromString(operation)),
      );

      const discovered = await relayer.waitForOperation(operationId);
      expect(discovered.status).toBe('waiting');
      await sleep(2 * L1_OPERATIONS_POLL_INTERVAL_MS);
      const stillWaiting = (await relayer.store.getPendingL1Operation(operationId))!;
      expect(stillWaiting.status).toBe('waiting');
      expect(stillWaiting.lastCheckedAt).toBeUndefined();
      expect(stillWaiting.attempts).toBe(0);
      expect(await readExecuted(operation)).toBe(false);

      const tokenContract = getContract({ address: token, abi: TestERC20Abi, client: l1Client });
      await waitForL1(l1Client, await tokenContract.write.mint([operation, REWARD]));

      await relayer.waitForOperation(operationId, row => row.status === 'executed');
      expect(await readExecuted(operation)).toBe(true);
      expect(await tokenContract.read.balanceOf([operation])).toBe(0n);
    },
    TIMEOUT,
  );

  it(
    'never stores an operation waiting on a token the relayer does not watch',
    async () => {
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const unwatched = await deployOperation();
      const skippedId = await broadcast(
        unwatched,
        runCalldata,
        L1OperationCondition.balance(EthAddress.random(), EthAddress.fromString(unwatched)),
      );

      const watched = await deployOperation();
      await relayer.expectNeverStored(skippedId, await broadcast(watched, runCalldata));
      expect(await readExecuted(unwatched)).toBe(false);
    },
    TIMEOUT,
  );

  it(
    'never relays an operation that pays in a token the relayer cannot price',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const worthless = await deploy(l1Client, TestERC20Abi, TestERC20Bytecode, [
        'Worthless',
        'WRTH',
        l1Client.account.address,
      ]);
      const worthlessOperation = await deployOperation(worthless);
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const nonceBefore = await l1Client.getTransactionCount({ address: relayerAddress });
      const skippedId = await broadcast(worthlessOperation, runCalldata, L1OperationCondition.immediate(), worthless);

      const sentinel = await deployOperation();
      await relayer.expectNeverStored(skippedId, await broadcast(sentinel, runCalldata));
      expect(await readExecuted(worthlessOperation)).toBe(false);
      const worthlessContract = getContract({ address: worthless, abi: TestERC20Abi, client: l1Client });
      expect(await worthlessContract.read.balanceOf([relayerAddress])).toBe(0n);
      expect(await l1Client.getTransactionCount({ address: relayerAddress })).toBe(nonceBefore + 1);
    },
    TIMEOUT,
  );

  it(
    'defers an operation whose payout does not cover its gas',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deployOperation(token, 1n);
      const nonceBefore = await l1Client.getTransactionCount({ address: relayerAddress });
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const operationId = await broadcast(operation, runCalldata);

      const held = await relayer.waitForOperation(operationId, row => row.lastReason === 'unprofitable');

      expect(held.status).toBe('pending');
      expect(await readExecuted(operation)).toBe(false);
      expect(await l1Client.getTransactionCount({ address: relayerAddress })).toBe(nonceBefore);
    },
    TIMEOUT,
  );

  it(
    'blocks an operation whose target is listed',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deployOperation();
      await l1Client.request({
        method: 'anvil_setCode' as never,
        params: [SDN_LISTED_ADDRESS, await l1Client.getCode({ address: operation })] as never,
      });
      const tokenContract = getContract({ address: token, abi: TestERC20Abi, client: l1Client });
      await waitForL1(l1Client, await tokenContract.write.mint([SDN_LISTED_ADDRESS, REWARD]));
      const nonceBefore = await l1Client.getTransactionCount({ address: relayerAddress });
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const operationId = await broadcast(SDN_LISTED_ADDRESS, runCalldata);

      await relayer.waitForOperation(operationId, row => row.status === 'blocked');

      expect(await readExecuted(SDN_LISTED_ADDRESS)).toBe(false);
      expect(await l1Client.getTransactionCount({ address: relayerAddress })).toBe(nonceBefore);
    },
    TIMEOUT,
  );

  it(
    'blocks an operation whose simulated execution pays a listed recipient',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deployOperation();
      const nonceBefore = await l1Client.getTransactionCount({ address: relayerAddress });
      const runAndPayCalldata = Buffer.from(
        encodeFunctionData({ abi: MockOperationAbi, functionName: 'runAndPay', args: [SDN_LISTED_ADDRESS] }).slice(2),
        'hex',
      );
      const operationId = await broadcast(operation, runAndPayCalldata);

      await relayer.waitForOperation(operationId, row => row.status === 'blocked');

      expect(await readExecuted(operation)).toBe(false);
      expect(await l1Client.getTransactionCount({ address: relayerAddress })).toBe(nonceBefore);
    },
    TIMEOUT,
  );

  it(
    'is paid only when the work that a target runs in a try/catch completes',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const operation = await deploy(l1Client, MockCatchingOperationAbi, MockCatchingOperationBytecode, [
        token,
        REWARD,
        REWARD,
        CATCHING_OPERATION_WORK_ROUNDS,
      ]);
      const tokenContract = getContract({ address: token, abi: TestERC20Abi, client: l1Client });
      await waitForL1(l1Client, await tokenContract.write.mint([operation, 2n * REWARD]));
      const relayerBalanceBefore = await tokenContract.read.balanceOf([relayerAddress]);
      const runCalldata = Buffer.from(
        encodeFunctionData({ abi: MockCatchingOperationAbi, functionName: 'run' }).slice(2),
        'hex',
      );
      const operationId = await broadcast(operation, runCalldata);

      await relayer.waitForOperation(operationId, row => row.status === 'executed');

      const catchingOperation = getContract({ address: operation, abi: MockCatchingOperationAbi, client: l1Client });
      expect({
        relayerPaid: (await tokenContract.read.balanceOf([relayerAddress])) - relayerBalanceBefore,
        workDone: await catchingOperation.read.workDone(),
      }).toEqual({ relayerPaid: 2n * REWARD, workDone: true });
    },
    TIMEOUT,
  );
});
