// The rollup root on zk.money's light node: an in-process Aztec node and L1 sim (packages/sdk/test/lightnode) instead
// of anvil and upstream's e2e node. It gives the part of a `RollupSetup` that the portal fixtures, the relayer harness
// and the migration harness read. The light node seals each transaction into its own block and proves it at once.
import { DefaultWaitOpts } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { isL1ToL2MessageReady } from '@aztec-labs/aztec.js/messaging';
import type { AztecNode } from '@aztec-labs/aztec.js/node';
import { L1_DIRECT_WRITE_ACCOUNT_INDEX } from '@oxide/end-to-end/dest/src/aztec_e2e/fixtures/fixtures.js';
import { getLogger } from '@oxide/end-to-end/dest/src/aztec_e2e/fixtures/setup.js';
import { TestWallet } from '@oxide/end-to-end/dest/src/aztec_e2e/test-wallet/test_wallet.js';
import { createExtendedL1Client } from '@aztec-labs/ethereum/client';
import { RollupContract } from '@aztec-labs/ethereum/contracts';
import { EthCheatCodes } from '@aztec-labs/ethereum/test';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';
import { DateProvider } from '@aztec-labs/foundation/timer';
import type { TxReceipt } from '@aztec-labs/stdlib/tx';

import {
  type PasskeyTestAccountData,
  StubPasskeySigner,
  getPasskeyTestAccountData,
} from '@oxide/deploy-lib/passkey_test_account/index.js';
import { createFundedPasskeyTestAccounts } from '@oxide/end-to-end/dest/src/test_utils/rollup/passkey_accounts.js';
import type {
  RollupRootContext,
  RollupSetupCreateOptions,
} from '@oxide/end-to-end/dest/src/test_utils/rollup/rollup_setup.js';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foundry } from 'viem/chains';

import type { LightAztecNode } from '../../../../sdk/test/lightnode/lightNode.js';
import { type World, startWorld } from '../../../../sdk/test/lightnode/world.js';
import { getL1PrivateKey } from '../l1/l1.js';
import { type AppRollupRoot, type RollupPeriphery, deployRollupPeriphery } from './rollup_setup.js';

export class LightRollupSetup implements AppRollupRoot {
  readonly rollup: RollupContract;
  readonly nameRegistry: EthAddress;
  readonly depositSIPAFactory: EthAddress;
  readonly registrationSIPAFactory: EthAddress;
  readonly accountFactory: EthAddress;
  readonly namePortal: EthAddress;
  readonly forwardingTable: EthAddress;
  readonly sipaFactories: RollupPeriphery['sipaFactories'];
  readonly priceFeed: EthAddress;

  private constructor(
    readonly context: RollupRootContext,
    /** The passkey test accounts that the node's genesis funds. Every entry is also in `context.accounts`. */
    readonly fundedAccounts: PasskeyTestAccountData[],
    periphery: RollupPeriphery,
    private readonly lightNode: LightAztecNode,
    private readonly world: World,
    /** The first rollup's root stops the world, and with it the other rollup's node. */
    private readonly ownsWorld: boolean,
    private readonly pxeDirectory: string,
  ) {
    const { l1Client, l1ContractAddresses } = context.deployL1ContractsValues;
    this.rollup = new RollupContract(l1Client, l1ContractAddresses.rollupAddress.toString());
    this.nameRegistry = periphery.nameRegistry;
    this.depositSIPAFactory = periphery.depositSIPAFactory;
    this.registrationSIPAFactory = periphery.registrationSIPAFactory;
    this.accountFactory = periphery.accountFactory;
    this.namePortal = periphery.namePortal;
    this.forwardingTable = periphery.forwardingTable;
    this.sipaFactories = periphery.sipaFactories;
    this.priceFeed = periphery.priceFeed;
  }

  /** A light world, and the root of its first rollup with the funded passkey test accounts of `accounts`. */
  static async start({ accounts }: Pick<RollupSetupCreateOptions, 'accounts'> = {}): Promise<LightRollupSetup> {
    // The light node mines a tx before `sendTx` returns, but aztec.js polls for its receipt every second by default.
    DefaultWaitOpts.interval = 0.05;
    const funded = await passkeyTestAccounts(accounts);
    const world = await startWorld({ funded: funded.map(account => account.address) });
    try {
      return await LightRollupSetup.onNode(world, world.node, funded, true);
    } catch (err) {
      await world.stop();
      throw err;
    }
  }

  /**
   * The root of the world's second rollup: another Aztec deployment on the same L1, with its own registry, inbox and
   * outbox.
   */
  async otherRollup({ accounts }: Pick<RollupSetupCreateOptions, 'accounts'> = {}): Promise<LightRollupSetup> {
    const funded = await passkeyTestAccounts(accounts);
    const { node } = await this.world.otherRollup({ funded: funded.map(account => account.address) });
    return await LightRollupSetup.onNode(this.world, node, funded, false);
  }

  private static async onNode(
    world: World,
    lightNode: LightAztecNode,
    funded: PasskeyTestAccountData[],
    ownsWorld: boolean,
  ): Promise<LightRollupSetup> {
    const aztecNode = lightNode as unknown as AztecNode;
    const pxeDirectory = await mkdtemp(join(tmpdir(), 'app-e2e-light-pxe-'));
    let wallet: TestWallet | undefined;
    try {
      wallet = await TestWallet.create(aztecNode, { dataDirectory: pxeDirectory });
      await createFundedPasskeyTestAccounts(wallet, funded);
      const [l1ContractAddresses, { rollupVersion }] = await Promise.all([
        aztecNode.getL1ContractAddresses(),
        aztecNode.getNodeInfo(),
      ]);
      const l1Client = createExtendedL1Client([world.l1Url], getL1PrivateKey(L1_DIRECT_WRITE_ACCOUNT_INDEX), foundry);
      const deployL1ContractsValues = { l1Client, l1ContractAddresses, rollupVersion };
      const periphery = await deployRollupPeriphery(deployL1ContractsValues);
      const context: RollupRootContext = {
        wallet,
        accounts: funded.map(account => account.address),
        aztecNode,
        logger: getLogger(),
        deployL1ContractsValues,
        cheatCodes: { eth: new EthCheatCodes([world.l1Url], new DateProvider()) },
        config: { l1RpcUrls: [world.l1Url] },
      };
      return new LightRollupSetup(context, funded, periphery, lightNode, world, ownsWorld, pxeDirectory);
    } catch (err) {
      await wallet?.stop();
      await rm(pxeDirectory, { recursive: true, force: true });
      throw err;
    }
  }

  /** Waits until a block at the latest tip has inserted each message. The node takes them in when it is asked. */
  async makeInboxMessageConsumable(...messageKeys: Fr[]): Promise<void> {
    const { aztecNode } = this.context;
    await retryUntil(
      async () =>
        (await Promise.all(messageKeys.map(key => isL1ToL2MessageReady(aztecNode, key)))).every(ready => ready) ||
        undefined,
      'L1-to-L2 messages in the message tree',
      30,
      0.05,
    );
  }

  /** The light node proves each block when it seals it, so a mined receipt is already proven. */
  async waitForReceiptProven(receipt: TxReceipt): Promise<void> {
    const { proven } = await this.context.aztecNode.getChainTips();
    if (receipt.blockNumber === undefined || proven.block.number < receipt.blockNumber) {
      throw new Error(`Receipt ${receipt.txHash} is not in a proven block`);
    }
  }

  /**
   * Removes the light node's world state up to and including `blockNumber`, as a full node with a rolling history
   * retention does once a later block is final: it builds a later block if there is none, and mines L1 until that
   * block is final.
   */
  async pruneWorldStateHistoryPast(blockNumber: number): Promise<void> {
    if ((await this.lightNode.getBlockNumber()) <= blockNumber) {
      await this.lightNode.mineBlock();
    }
    const { eth } = this.context.cheatCodes;
    await retryUntil(
      async () => {
        if ((await this.lightNode.getChainTips()).finalized.block.number > blockNumber) {
          return true;
        }
        // L1 finalizes a block two epochs of 32 slots after it.
        await eth.mine(32);
        return false;
      },
      'a block after the pruned one final on L1',
      60,
      0.01,
    );
    await this.lightNode.pruneHistoryBefore(blockNumber + 1);
  }

  /** The light node has no prover to start. */
  startProverForPortal(): Promise<void> {
    return Promise.resolve();
  }

  /** The light node puts the Outbox root of each block on L1 when it seals the block. */
  assertSettlesOutbox(): void {}

  async teardown(): Promise<void> {
    try {
      await this.context.wallet.stop();
      await rm(this.pxeDirectory, { recursive: true, force: true });
    } finally {
      if (this.ownsWorld) {
        await this.world.stop();
      }
    }
  }
}

/** The given passkey accounts, or `amount` generated ones. Defaults to 2 generated accounts, as Oxide's root does. */
function passkeyTestAccounts(
  accounts: RollupSetupCreateOptions['accounts'] = { amount: 2 },
): Promise<PasskeyTestAccountData[]> {
  if ('passkey' in accounts) {
    return Promise.resolve(accounts.passkey);
  }
  return Promise.all(
    Array.from({ length: accounts.amount }, () =>
      getPasskeyTestAccountData(Fr.random(), Fr.random(), [StubPasskeySigner.random()]),
    ),
  );
}
