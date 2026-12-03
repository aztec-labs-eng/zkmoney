import { FeeAssetHandlerAbi } from '@aztec-foundation/l1-artifacts/FeeAssetHandlerAbi';
import { TestERC20Abi } from '@aztec-foundation/l1-artifacts/TestERC20Abi';
import { TestERC20Bytecode } from '@aztec-foundation/l1-artifacts/TestERC20Bytecode';
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { FeeJuiceContract } from '@aztec-labs/aztec.js/protocol';
import { getFeeJuiceBalance } from '@aztec-labs/aztec.js/utils';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { retryUntil } from '@aztec-labs/foundation/retry';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { PORTAL_CONSTANT_SECRET } from '@oxide/oxide-lib/oxide_constants.gen.js';

import { FPCFunderFeePoolAbi, FPCFunderFeePoolBytecode } from '@obsidion/l1-contracts/abis/FPCFunderFeePool.js';
import { FPCFunderTestnetAbi, FPCFunderTestnetBytecode } from '@obsidion/l1-contracts/abis/FPCFunderTestnet.js';
import { FeePoolAbi, FeePoolBytecode } from '@obsidion/l1-contracts/abis/FeePool.js';
import { IFPCFunderAbi } from '@obsidion/l1-contracts/abis/IFPCFunder.js';
import { MockSwapRouterAbi, MockSwapRouterBytecode } from '@obsidion/l1-contracts/abis/MockSwapRouter.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import { type Address, type GetContractReturnType, type Hex, getContract } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FLOOR_CLEARING_ETH_USD, setEthUsdPrice } from './test_utils/l1/gas.js';
import { deploy, getL1PrivateKey, waitForL1 } from './test_utils/l1/l1.js';
import { RelayerHarness, relayerDeploymentAt } from './test_utils/relayer_harness.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;
/** Sepolia UniversalRouter, pinned in `FPCFunderTestnet`. The mock router is etched here. */
const UNIVERSAL_ROUTER = '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b' as Address;
/** The fpc-funding mode never touches the portal; the manifest just needs a syntactically valid address. */
const DUMMY_PORTAL = '0x0000000000000000000000000000000000000001' as Address;
const TOKEN_UNIT = 10n ** 18n;
const FUNDING_CAP = 500n * TOKEN_UNIT;
const BRIDGE_ID = 'bri-local';
const DAY = 86_400n;
/** A FeePool rate cap that never limits a pull in these tests. */
const UNLIMITED_AMOUNT_PER_PERIOD = 10n ** 30n;

const RELAYER_PRIVATE_KEY_ENV_VAR = 'OXIDE_E2E_RELAYER_PRIVATE_KEY';

type TokenContract = GetContractReturnType<typeof TestERC20Abi, ExtendedViemWalletClient>;
type FunderContract = GetContractReturnType<typeof IFPCFunderAbi, ExtendedViemWalletClient>;
type FeeAssetHandlerContract = GetContractReturnType<typeof FeeAssetHandlerAbi, ExtendedViemWalletClient>;

interface FundingDeposit {
  blockNumber: bigint;
  feeAssetAmount: bigint;
  bounty: bigint;
  key: Hex;
  index: bigint;
}

describe('e2e_fpc_funding', () => {
  let rollupSetup: LightRollupSetup;
  let l1Client: ExtendedViemWalletClient;
  let beneficiary: AztecAddress;
  let inputToken: TokenContract;
  let feeAsset: TokenContract;
  let feeAssetHandler: FeeAssetHandlerContract;
  let funder: FunderContract;
  let feePool: Address;
  let fpcFunderFeePool: Address;
  let executor: Address;
  let relayerAddress: Address;
  let swapOutput: bigint;
  let relayer: RelayerHarness | undefined;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    l1Client = rollupSetup.context.deployL1ContractsValues.l1Client;
    // This account receives the fee juice but never sends a transaction in these tests.
    beneficiary = rollupSetup.context.accounts[1];
    // At this price a bounty that has not ramped, 1 bps of the funded balance, clears the relayer's floor.
    await setEthUsdPrice(rollupSetup, FLOOR_CLEARING_ETH_USD);
  }, TIMEOUT);

  afterAll(() => rollupSetup.teardown());

  beforeEach(async () => {
    relayer = undefined;

    const { l1ContractAddresses, rollupVersion } = rollupSetup.context.deployL1ContractsValues;
    const inputTokenAddress = await deploy(l1Client, TestERC20Abi, TestERC20Bytecode, [
      'Oxide E2E USD',
      'oUSD',
      l1Client.account.address,
    ]);
    inputToken = getContract({ address: inputTokenAddress, abi: TestERC20Abi, client: l1Client });

    // Stub the swap route. The mainnet fork tests cover the real pools.
    const mockRouter = await deploy(l1Client, MockSwapRouterAbi, MockSwapRouterBytecode);
    await l1Client.request({
      method: 'anvil_setCode' as never,
      params: [UNIVERSAL_ROUTER, await l1Client.getCode({ address: mockRouter })] as never,
    });
    feeAsset = getContract({
      address: l1ContractAddresses.feeJuiceAddress.toString(),
      abi: TestERC20Abi,
      client: l1Client,
    });
    feeAssetHandler = getContract({
      address: l1ContractAddresses.feeAssetHandlerAddress!.toString(),
      abi: FeeAssetHandlerAbi,
      client: l1Client,
    });
    await refillRouter();
    swapOutput = await feeAsset.read.balanceOf([UNIVERSAL_ROUTER]);
    expect(swapOutput).toBeGreaterThan(0n);

    const funderAddress = await deploy(l1Client, FPCFunderTestnetAbi, FPCFunderTestnetBytecode, [
      l1ContractAddresses.registryAddress.toString(),
      BigInt(rollupVersion),
      beneficiary.toString(),
      inputToken.address,
    ]);
    funder = getContract({ address: funderAddress, abi: IFPCFunderAbi, client: l1Client });
    expect((await funder.read.FEE_ASSET()).toLowerCase()).toBe(feeAsset.address.toLowerCase());
    expect((await funder.read.inputToken()).toLowerCase()).toBe(inputToken.address.toLowerCase());
    executor = (await deployOperationExecutor(l1Client)).toString();

    feePool = await deploy(l1Client, FeePoolAbi, FeePoolBytecode, [l1Client.account.address, feeAsset.address]);
    fpcFunderFeePool = await deploy(l1Client, FPCFunderFeePoolAbi, FPCFunderFeePoolBytecode, [
      l1ContractAddresses.registryAddress.toString(),
      BigInt(rollupVersion),
      beneficiary.toString(),
      feePool,
      TOKEN_UNIT,
    ]);
    const { timestamp } = await l1Client.getBlock();
    const pool = getContract({ address: feePool, abi: FeePoolAbi, client: l1Client });
    const appendTx = await pool.write.append([
      {
        spender: fpcFunderFeePool,
        idleTimeout: DAY,
        reserve: 0n,
        activeUntil: timestamp + 30n * DAY,
        amountPerPeriod: UNLIMITED_AMOUNT_PER_PERIOD,
        period: DAY,
      },
      0n,
    ]);
    await waitForL1(l1Client, appendTx);
  });

  afterEach(async () => {
    await relayer?.stop();
  });

  it('relays a balance below the cap and credits the beneficiary on L2', async () => {
    await startRelayer(false);
    await waitForL1(l1Client, await inputToken.write.mint([funder.address, 200n * TOKEN_UNIT]));

    const deposit = await waitForFunding(1);

    expect(await inputToken.read.balanceOf([funder.address])).toBe(0n);
    expect(deposit.feeAssetAmount).toBe(swapOutput);
    expect(deposit.bounty).toBeGreaterThan(0n);
    expect(deposit.bounty).toBeLessThanOrEqual(20n * TOKEN_UNIT);
    expect(await inputToken.read.balanceOf([relayerAddress])).toBe(deposit.bounty);
    expect(await inputToken.read.balanceOf([executor])).toBe(0n);
    expect(await feeAsset.read.balanceOf([funder.address])).toBe(0n);
    expect(await fundingEvents()).toHaveLength(1);
    expect(await funder.read.quoteBalanceAndBounty({ blockNumber: deposit.blockNumber })).toEqual([0n, 0n]);

    const balanceBefore = await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode);
    await rollupSetup.makeInboxMessageConsumable(Fr.fromHexString(deposit.key));
    await claimDeposit(deposit);
    expect(await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode)).toBe(
      balanceBefore + deposit.feeAssetAmount,
    );
  });

  it('funds 1,200 input tokens as 500, 500, and 200 across L1 blocks and claims all three deposits', async () => {
    await startRelayer(false);
    await waitForL1(l1Client, await inputToken.write.mint([funder.address, 1200n * TOKEN_UNIT]));

    const first = await waitForFunding(1);
    expect(await inputToken.read.balanceOf([funder.address])).toBe(700n * TOKEN_UNIT);
    expect(first.feeAssetAmount).toBe(swapOutput);
    expect(first.bounty).toBeGreaterThan(0n);
    expect(first.bounty).toBeLessThanOrEqual(FUNDING_CAP / 10n);
    expect(await funder.read.quoteBalanceAndBounty({ blockNumber: first.blockNumber })).toEqual([0n, 0n]);

    await refillRouter();
    const second = await waitForFunding(2);
    expect(second.blockNumber).toBeGreaterThan(first.blockNumber);
    expect(await inputToken.read.balanceOf([funder.address])).toBe(200n * TOKEN_UNIT);
    expect(second.feeAssetAmount).toBe(swapOutput);
    expect(second.bounty).toBeGreaterThan(0n);
    expect(second.bounty).toBeLessThanOrEqual(FUNDING_CAP / 10n);
    expect(await funder.read.quoteBalanceAndBounty({ blockNumber: second.blockNumber })).toEqual([0n, 0n]);

    await refillRouter();
    const third = await waitForFunding(3);
    expect(third.blockNumber).toBeGreaterThan(second.blockNumber);
    expect(await inputToken.read.balanceOf([funder.address])).toBe(0n);
    expect(third.feeAssetAmount).toBe(swapOutput);
    expect(third.bounty).toBeGreaterThan(0n);
    expect(third.bounty).toBeLessThanOrEqual(20n * TOKEN_UNIT);
    expect(await funder.read.quoteBalanceAndBounty({ blockNumber: third.blockNumber })).toEqual([0n, 0n]);

    expect(await inputToken.read.balanceOf([relayerAddress])).toBe(first.bounty + second.bounty + third.bounty);
    expect(await inputToken.read.balanceOf([executor])).toBe(0n);
    expect(await feeAsset.read.balanceOf([funder.address])).toBe(0n);
    expect(await fundingEvents()).toHaveLength(3);

    await rollupSetup.makeInboxMessageConsumable(
      Fr.fromHexString(first.key),
      Fr.fromHexString(second.key),
      Fr.fromHexString(third.key),
    );
    const balanceBefore = await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode);
    await claimDeposit(first);
    expect(await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode)).toBe(
      balanceBefore + first.feeAssetAmount,
    );
    await claimDeposit(second);
    expect(await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode)).toBe(
      balanceBefore + first.feeAssetAmount + second.feeAssetAmount,
    );
    await claimDeposit(third);
    expect(await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode)).toBe(
      balanceBefore + first.feeAssetAmount + second.feeAssetAmount + third.feeAssetAmount,
    );
  });

  it('calls the FPCFunderFeePool, which pays no bounty, and credits the beneficiary on L2', async () => {
    await startRelayer(true);
    const relayerBalanceBefore = await feeAsset.read.balanceOf([relayerAddress]);
    await waitForL1(l1Client, await feeAssetHandler.write.mint([feePool]));
    const pooled = await feeAsset.read.balanceOf([feePool]);

    const [event] = await retryUntil(
      async () => {
        relayer!.assertHealthy();
        const events = await l1Client.getContractEvents({
          address: fpcFunderFeePool,
          abi: FPCFunderFeePoolAbi,
          eventName: 'Funded',
          fromBlock: 0n,
        });
        return events.length > 0 ? events : undefined;
      },
      'FeePool funding call from the relayer',
      120,
      1,
    );
    const { feeAssetAmount, index, key } = event.args;
    if (feeAssetAmount === undefined || index === undefined || key === undefined) {
      throw new Error('Funded event is missing args');
    }

    expect(feeAssetAmount).toBe(pooled);
    expect(await feeAsset.read.balanceOf([feePool])).toBe(0n);
    expect(await feeAsset.read.balanceOf([relayerAddress])).toBe(relayerBalanceBefore);

    const balanceBefore = await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode);
    await rollupSetup.makeInboxMessageConsumable(Fr.fromHexString(key));
    await claimDeposit({ feeAssetAmount, index });
    expect(await getFeeJuiceBalance(beneficiary, rollupSetup.context.aztecNode)).toBe(balanceBefore + feeAssetAmount);
  });

  /**
   * Without `allowUnprofitable`, the relayer keeps the production profit policy: it calls the funder once the bounty
   * covers its gas.
   */
  async function startRelayer(allowUnprofitable: boolean): Promise<void> {
    const relayerPrivateKey = getL1PrivateKey(9);
    relayerAddress = privateKeyToAccount(relayerPrivateKey).address;
    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-relayer-fpc-funding-e2e-',
      relayerPrivateKey,
      deployment: relayerDeploymentAt(DUMMY_PORTAL, rollupSetup, {
        token: inputToken.address,
        operationExecutor: executor,
        fpcFunder: funder.address,
        bridgeId: BRIDGE_ID,
        features: {
          'fea-fee-pool': {
            project: 'fee-pool',
            bridges: { funded: BRIDGE_ID },
            contracts: { feePool, fpcFunderFeePool },
            variables: {},
          },
        },
      }),
      config: {
        readL1RpcUrl: getL1RpcUrl(rollupSetup),
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['fpc-funding'],
        signer: { backend: 'env', privateKeyEnvVar: RELAYER_PRIVATE_KEY_ENV_VAR },
        disableSubmission: false,
        allowUnprofitable,
        fpcFundingPollIntervalMs: 2_000,
      },
    });
  }

  async function refillRouter(): Promise<void> {
    // The mock pays its whole fee-asset balance, so each funding call needs a refill.
    await waitForL1(l1Client, await feeAssetHandler.write.mint([UNIVERSAL_ROUTER]));
  }

  function fundingEvents() {
    return l1Client.getContractEvents({
      address: funder.address,
      abi: IFPCFunderAbi,
      eventName: 'Funded',
      fromBlock: 0n,
    });
  }

  async function waitForFunding(callNumber: number): Promise<FundingDeposit> {
    const event = await retryUntil(
      async () => {
        relayer!.assertHealthy();
        return (await fundingEvents())[callNumber - 1];
      },
      `FPC funding call ${callNumber} from the relayer`,
      120,
      1,
    );
    const { feeAssetAmount, bounty, key, index } = event.args;
    if (feeAssetAmount === undefined || bounty === undefined || key === undefined || index === undefined) {
      throw new Error('Funded event is missing args');
    }
    return { blockNumber: event.blockNumber, feeAssetAmount, bounty, key, index };
  }

  async function claimDeposit(deposit: Pick<FundingDeposit, 'feeAssetAmount' | 'index'>): Promise<void> {
    const { wallet, accounts } = rollupSetup.context;
    const feeJuice = FeeJuiceContract.withWallet(wallet);
    await feeJuice.methods
      .claim(beneficiary, deposit.feeAssetAmount, new Fr(PORTAL_CONSTANT_SECRET), new Fr(deposit.index))
      .send({ from: accounts[0] });
  }
});
