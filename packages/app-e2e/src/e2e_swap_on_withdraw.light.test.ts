import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import {
  type SwapOnWithdrawArgs,
  assertSwapEscrowDeployable,
  buildSwapOnWithdraw,
} from '@obsidion/app-client/withdraw_escrows/swap.js';
import { finalizationRequestOf } from '@obsidion/app-client/withdrawal_finalization_request.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { MintableTokenAbi, MintableTokenBytecode } from '@obsidion/l1-contracts/abis/MintableToken.js';
import { MockCurve3PoolAbi, MockCurve3PoolBytecode } from '@obsidion/l1-contracts/abis/MockCurve3Pool.js';
import { MockUniswapV2PairAbi, MockUniswapV2PairBytecode } from '@obsidion/l1-contracts/abis/MockUniswapV2Pair.js';
import {
  MockUniversalRouterAbi,
  MockUniversalRouterBytecode,
} from '@obsidion/l1-contracts/abis/MockUniversalRouter.js';
import { MockWETH9Abi, MockWETH9Bytecode } from '@obsidion/l1-contracts/abis/MockWETH9.js';
import { SwapEscrowAbi } from '@obsidion/l1-contracts/abis/SwapEscrow.js';
import { SwapEscrowFactoryAbi } from '@obsidion/l1-contracts/abis/SwapEscrowFactory.js';
import { L1OperationCondition, computeL1OperationId } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import {
  MAX_DAI_FOR_GAS,
  SwapRoute,
  deploySwapEscrowFactory,
  encodeSwapEscrowDeploy,
  predictSwapEscrowAddress,
} from '@obsidion/l1-contracts/swap_on_withdraw.js';
import { type Address, createPublicClient, getContract, http } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { deploy, expectContractCode, waitForL1 } from './test_utils/l1/l1.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';
import { depositToAlice, startWithdrawalRelayer } from './test_utils/withdrawal_relayer.js';

const TIMEOUT = 600_000;

const DEPOSIT_AMOUNT = 1_000n * 10n ** 18n;
const WITHDRAWAL_RELAYER_TIP = 100n * 10n ** 18n;
const PROVER_TIP = 70n * 10n ** 18n;
const ESCROW_FUNDING = DEPOSIT_AMOUNT - WITHDRAWAL_RELAYER_TIP - PROVER_TIP;
const SWAP_TIP = 100n * 10n ** 18n;
const STABLE_DECIMALS = 6;
const USDT_RATE = 99n * 10n ** 4n;
const POOL_LIQUIDITY = 1_000_000n * 10n ** 6n;
const DAI_FOR_GAS = 20n * 10n ** 18n;
const PAIR_DAI_RESERVE = 100_000n * 10n ** 18n;
const PAIR_WETH_RESERVE = 50n * 10n ** 18n;
const GAS_ETH_OUT = (DAI_FOR_GAS * 997n * PAIR_WETH_RESERVE) / (PAIR_DAI_RESERVE * 1000n + DAI_FOR_GAS * 997n);

const BOB_L1_RECIPIENT = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);
const RECOVERY_ACCOUNT = EthAddress.fromString(`0x${'5afe'.padStart(40, '0')}`);

describe('e2e_swap_on_withdraw', () => {
  let rollupSetup: LightRollupSetup;
  const logger = getLogger();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
  }, TIMEOUT);

  afterAll(() => rollupSetup.teardown());

  it(
    'completes the broadcast swap through the stock relayer once the withdrawal funds the escrow',
    async () => {
      const { accounts, deployL1ContractsValues, wallet } = rollupSetup.context;
      const { l1Client } = deployL1ContractsValues;
      const publicClient = createPublicClient({
        chain: l1Client.chain,
        transport: http(getL1RpcUrl(rollupSetup)),
        ccipRead: false,
      });

      const portal = await new PortalFactory(rollupSetup).deployPortal({ mintAmount: DEPOSIT_AMOUNT });
      const dai = EthAddress.fromString(portal.token.address);
      const { contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
        from: accounts[0],
      });

      const usdt = await deploy(l1Client, MintableTokenAbi, MintableTokenBytecode, [
        'Mock USDT',
        'mUSDT',
        STABLE_DECIMALS,
      ]);
      const usdc = await deploy(l1Client, MintableTokenAbi, MintableTokenBytecode, [
        'Mock USDC',
        'mUSDC',
        STABLE_DECIMALS,
      ]);
      const weth = await deploy(l1Client, MockWETH9Abi, MockWETH9Bytecode);
      const pair = await deploy(l1Client, MockUniswapV2PairAbi, MockUniswapV2PairBytecode, [dai.toString(), weth]);
      await waitForL1(l1Client, await portal.token.write.mint([pair, PAIR_DAI_RESERVE]));
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: weth,
          abi: MockWETH9Abi,
          functionName: 'deposit',
          value: PAIR_WETH_RESERVE,
        }),
      );
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: weth,
          abi: MockWETH9Abi,
          functionName: 'transfer',
          args: [pair, PAIR_WETH_RESERVE],
        }),
      );
      await waitForL1(
        l1Client,
        await l1Client.writeContract({ address: pair, abi: MockUniswapV2PairAbi, functionName: 'sync' }),
      );
      const router = await deploy(l1Client, MockUniversalRouterAbi, MockUniversalRouterBytecode);
      const threePool = await deploy(l1Client, MockCurve3PoolAbi, MockCurve3PoolBytecode);
      const usdtContract = getContract({ address: usdt, abi: MintableTokenAbi, client: l1Client });
      await waitForL1(l1Client, await usdtContract.write.mint([threePool, POOL_LIQUIDITY]));
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: threePool,
          abi: MockCurve3PoolAbi,
          functionName: 'setCoins',
          args: [dai.toString(), usdc, usdt],
        }),
      );
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: threePool,
          abi: MockCurve3PoolAbi,
          functionName: 'setRate',
          args: [usdt, USDT_RATE],
        }),
      );
      const swapEscrowFactoryV2 = await deploySwapEscrowFactory(l1Client, publicClient, {
        dai: dai.toString(),
        usdc,
        usdt,
        weth,
        router,
        threePool,
        ethUsdFeed: rollupSetup.priceFeed.toString(),
        daiWethPair: pair,
      });
      const escrowImplementation = await publicClient.readContract({
        address: swapEscrowFactoryV2,
        abi: SwapEscrowFactoryAbi,
        functionName: 'IMPLEMENTATION',
      });
      expect(
        await publicClient.readContract({
          address: escrowImplementation,
          abi: SwapEscrowAbi,
          functionName: 'MAX_DAI_FOR_GAS',
        }),
      ).toBe(MAX_DAI_FOR_GAS);

      const { store, relayer, executor, waitForOperation, stop } = await startWithdrawalRelayer(
        rollupSetup,
        portal,
        broadcaster,
      );
      try {
        logger.info('Alice deposits');
        const [alice] = accounts;
        await depositToAlice(rollupSetup, portal, DEPOSIT_AMOUNT);

        logger.info('Alice submits the withdraw + broadcast as one L2 tx');
        const swapArgs: SwapOnWithdrawArgs = {
          broadcaster,
          swapEscrowFactoryV2: EthAddress.fromString(swapEscrowFactoryV2),
          dai,
          from: alice,
          plainWithdrawalExecutor: portal.plainWithdrawalExecutor,
          amount: DEPOSIT_AMOUNT,
          withdrawalRelayerTip: WITHDRAWAL_RELAYER_TIP,
          proverTip: PROVER_TIP,
          route: SwapRoute.USDT,
          l1Recipient: BOB_L1_RECIPIENT,
          daiForGas: DAI_FOR_GAS,
          minEthForGas: GAS_ETH_OUT,
          recoveryAccount: RECOVERY_ACCOUNT,
          relayerTip: SWAP_TIP,
          portal: portal.portal.address,
        };
        const swap = buildSwapOnWithdraw(swapArgs);

        const escrowArgs = {
          route: SwapRoute.USDT,
          recipient: BOB_L1_RECIPIENT.toString(),
          daiForGas: DAI_FOR_GAS,
          minEthForGas: GAS_ETH_OUT,
          recoveryCommitment: deriveRecoveryCommitment(swap.recoverySalt, RECOVERY_ACCOUNT).toString(),
          relayerTip: SWAP_TIP,
          nonce: swap.nonce,
        };
        const escrow = swap.escrow.toString() as Address;
        expect(escrow.toLowerCase()).toBe(
          (await predictSwapEscrowAddress(publicClient, swapEscrowFactoryV2, escrowArgs)).toLowerCase(),
        );
        await assertSwapEscrowDeployable(publicClient, swap);
        const swapOnWrongFactory = buildSwapOnWithdraw({
          ...swapArgs,
          swapEscrowFactoryV2: EthAddress.fromString(router),
        });
        await expect(assertSwapEscrowDeployable(publicClient, swapOnWrongFactory)).rejects.toThrow(/did not confirm/);

        const deployCalldata = Buffer.from(encodeSwapEscrowDeploy(escrowArgs).slice(2), 'hex');
        const swapCondition: L1OperationCondition = L1OperationCondition.balance(dai, swap.escrow);
        const swapOperation = {
          target: EthAddress.fromString(swapEscrowFactoryV2),
          payoutToken: dai,
          calldata: deployCalldata,
          condition: swapCondition,
        };
        const { receipt, withdrawals } = await portal.prebuiltOps(swap.operation).submit(alice, [swap.broadcast]);
        const operationId = computeL1OperationId(swapOperation);
        const withdrawalId = finalizationRequestOf(
          { broadcaster, portal: portal.portal.address, payoutToken: dai },
          withdrawals[0].finalizationData,
          receipt.txHash,
        ).operationId;
        const discovered = await waitForOperation(operationId);
        const withdrawal = (await store.getPendingL1Operation(withdrawalId))!;
        expect(withdrawal.l2TxHash).toBe(receipt.txHash.toString());
        expect(discovered.l2TxHash).toBe(withdrawal.l2TxHash);
        expect(discovered.target.equals(EthAddress.fromString(swapEscrowFactoryV2))).toBe(true);
        expect(discovered.payoutToken.equals(dai)).toBe(true);
        expect(discovered.calldata.equals(deployCalldata)).toBe(true);

        expect(discovered.condition).toEqual(swapCondition);
        await waitForOperation(withdrawalId, row => row.status === 'executed');

        await waitForOperation(operationId, row => row.status === 'executed');

        expect(await publicClient.getBalance({ address: BOB_L1_RECIPIENT.toString() })).toBe(GAS_ETH_OUT);
        expect((await usdtContract.read.balanceOf([BOB_L1_RECIPIENT.toString()])) as bigint).toBe(
          ((ESCROW_FUNDING - SWAP_TIP - DAI_FOR_GAS) * USDT_RATE) / 10n ** 18n,
        );
        expect(await portal.getPublicTokenBalance(relayer)).toBe(WITHDRAWAL_RELAYER_TIP + SWAP_TIP);
        expect(await portal.getPublicTokenBalance(executor)).toBe(0n);
        expect(await portal.getPublicTokenBalance(swap.escrow)).toBe(0n);
        await expectContractCode(l1Client, escrow);
        logger.info(`Swap executed; relayer ${relayer} earned ${SWAP_TIP}`);
      } finally {
        await stop();
      }
    },
    TIMEOUT,
  );
});
