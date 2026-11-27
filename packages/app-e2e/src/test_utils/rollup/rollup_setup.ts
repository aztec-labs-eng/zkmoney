// zk.money's half of the rollup root: the name registry stack and the ETH/USD feed that the periphery reads, on top of
// oxide's bridge root (`@oxide/end-to-end`).
import type { EndToEndContext } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  type PasskeyTestAccountData,
  StubPasskeySigner,
  buildPasskeyTestSpendMetadata,
  getPasskeyTestAccountData,
} from '@oxide/deploy-lib/passkey_test_account/index.js';
import {
  MockVerifierAbi,
  MockVerifierBytecode,
  OxidePortalContract,
  deployContract,
  deployFirstProverProofSubmitter,
  deployForwardingTable,
  deployNameRegistryStack,
  deployOxideAccountFactory,
} from '@oxide/l1-contracts';
import { buildSpendMetadata } from '@oxide/oxide-client/spend_metadata.js';
import type { SpendMetadata } from '@oxide/oxide-client/token_operations_collector.js';
import type { RefundOwner } from '@oxide/oxide-lib/migration_signature.js';

import path from 'node:path';
import {
  type Address,
  type Chain,
  type Hex,
  createPublicClient,
  createWalletClient,
  custom,
  parseAbiItem,
  publicActions,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { estimateFeesPerGas } from 'viem/actions';

import { installPriceFeedStub } from '../l1/price_feed_stub.js';

export interface RollupSetupCreateOptions extends BridgeRollupSetupCreateOptions {
  /**
   * The prover id `mode: 'prover'` proves under, so the Portal records it as the first prover. Defaults to the prover
   * node's publisher. A relayer that collects the prover tips must be this address, since the Portal pays only it.
   */
  proverId?: EthAddress;
  /** Keeps an ETH/USD feed that is already at the feed address, for an L1 that another rollup shares. */
  keepPriceFeed?: boolean;
}

export class RollupSetup {
  /** Pre-built handle to the rollup contract on L1. Tests use it for epoch / archive lookups. */
  readonly rollup: RollupContract;

  private proverNode?: AztecNodeService;

  private constructor(
    public readonly context: EndToEndContext,
    /**
     * Genesis-funded passkey test accounts with their secrets, for spend-metadata resolution and migration
     * signatures. Every entry is also in `context.accounts`.
     */
    public readonly fundedAccounts: PasskeyTestAccountData[],
    /**
     * One genesis-funded upstream Schnorr account, constructor-based, so its address preimage commits to no passkey
     * (`immutables_hash` is zero). It stands in for the fallback-key owners of production - shared-secret escrow
     * contracts, say - whose refunds go through the fallback-key mode. Not in `context.accounts`.
     */
    public readonly schnorrAccount: InitialAccountData,
    /** The NameRegistry the suite's portals and record reads pin. */
    public readonly nameRegistry: EthAddress,
    /** The deposit SIPA factory that the suite's deposit subsidies list. */
    public readonly depositSIPAFactory: EthAddress,
    /** The registration SIPA factory that the suite's deposit subsidies list. */
    public readonly registrationSIPAFactory: EthAddress,
    /** The account factory whose accounts the registration factory registers. */
    public readonly accountFactory: EthAddress,
    /** The NamePortal that the registration factory notifies L2 through. */
    public readonly namePortal: EthAddress,
    /** The forwarding table that both factories pin. It has no rows; a suite lists its portals with `addRow`. */
    public readonly forwardingTable: EthAddress,
    /** The chain's ETH/USD feed */
    public readonly priceFeed: EthAddress,
    private readonly proverMode: boolean,
    private readonly proverId?: EthAddress,
  ) {
    const { l1Client, l1ContractAddresses } = context.deployL1ContractsValues;
    this.rollup = new RollupContract(l1Client, l1ContractAddresses.rollupAddress.toString());
  }

  /**
   * Boots anvil, the Aztec node + L1 rollup contracts + funded accounts and prepares them for test use:
   * marks pre-test blocks as proven, so the real prover only has to handle the test's own blocks, and
   * stubs the chain's ETH/USD feed so anything that prices gas finds an answer. Run this once per test suite.
   *
   * The accounts are passkey test accounts, generated here or given by the caller, rather than Schnorr accounts from
   * upstream `setup`: the refund flows need the passkey their address commits to, and `EndToEndContext` does not expose
   * the data of accounts it creates.
   */
  static async create(opts: RollupSetupCreateOptions = {}): Promise<RollupSetup> {
    const accounts = opts.accounts ?? { amount: 2 };
    const fundedAccounts =
      'passkey' in accounts
        ? accounts.passkey
        : await Promise.all(
            Array.from({ length: accounts.amount }, () =>
              getPasskeyTestAccountData(Fr.random(), Fr.random(), [StubPasskeySigner.random()]),
            ),
          );
    // The constructor-based flavour keeps the signing key in a private note, so the address preimage has a zero
    // immutables hash. The initializerless flavour would commit the key in the immutables hash instead, and then the
    // fallback-key refund mode would not apply.
    const [schnorrAccount] = await generateSchnorrAccounts(1, 'schnorr');
    const mode = opts.mode ?? 'automine';
    const pipelined = mode !== 'automine';
    const l1PollingIntervalMS = pipelined ? undefined : AUTOMINE_L1_POLLING_INTERVAL_MS;
    if (opts.setupOptions?.startProverNode !== undefined) {
      throw new Error("Do not set startProverNode; use `mode: 'prover'` to run with a prover node");
    }
    // The wide proof-submission window keeps a slow-proving epoch (a suite's whole setup can land in one epoch, taking
    // many minutes of wasm proving) from expiring its window and pruning the chain. The 16s slot and 2.5s block
    // duration give 4 blocks per checkpoint, the minimum the sequencer accepts because a checkpoint must be able to
    // clear a full Inbox backlog. Caller options override either preset.
    const setupOptions: SetupOptions = {
      ...(pipelined
        ? { ...PIPELINING_SETUP_OPTS, aztecSlotDuration: 16, blockDurationMs: 2500, aztecProofSubmissionEpochs: 16 }
        : AUTOMINE_E2E_OPTS),
      // An OS-assigned port, so the suite's anvil never collides with a sandbox or another suite on 8545.
      anvilPort: 0,
      ...opts.setupOptions,
    };
    const ctx = await setup(0, {
      ...setupOptions,
      additionallyFundedAccounts: [
        ...(setupOptions.additionallyFundedAccounts ?? []),
        ...fundedAccounts.map(toGenesisFundedAccount),
        schnorrAccount,
      ],
    });
    await createFundedPasskeyTestAccounts(ctx.wallet, fundedAccounts);
    // Consumers read accounts off the context; register the ones created here.
    ctx.accounts.push(...fundedAccounts.map(a => a.address));
    // setup() hands back the sequencer publisher's L1 account (anvil #0). The tests' L1 writes race
    // the publisher's pending txs on nonces ("replacement transaction underpriced"), so re-point
    // the test-side client at the dedicated direct-write account.
    const directWriteKey = getPrivateKeyFromIndex(L1_DIRECT_WRITE_ACCOUNT_INDEX)!;
    ctx.deployL1ContractsValues.l1Client = createExtendedL1Client(
      ctx.aztecNodeConfig.l1RpcUrls,
      privateKeyToAccount(`0x${directWriteKey.toString('hex')}`),
      withFeesBeforeFill(ctx.deployL1ContractsValues.l1Client.chain),
      l1PollingIntervalMS,
    );
    if (pipelined) {
      // Establish a clean baseline: advance past the current epoch and mark everything built so far
      // (account deployment etc.) as proven via cheat code. This prevents the real prover from
      // trying to re-prove pre-test blocks whose txs may have been evicted from the main node's
      // mempool.
      await ctx.cheatCodes.rollup.advanceToNextEpoch();
      await ctx.cheatCodes.rollup.markAsProven();
    } else {
      // No prover to shield from pre-test blocks; just mark them proven so a later warp across the
      // proof-submission window can't prune them.
      await ctx.cheatCodes.rollup.markAsProven();
    }
    // Right after the epoch cheats the node briefly rejects or drops txs ("Block header not
    // found" while world state catches up, "Tx dropped by P2P node" from the epoch-boundary
    // mempool eviction); a retried no-op tx absorbs those races so tests don't hit them on their
    // first operation. Persistent failure still surfaces via the retry deadline.
    await retryUntil(
      async () => {
        try {
          await ctx.wallet.sendTx(ExecutionPayload.empty(), { from: ctx.accounts[0] });
          return true;
        } catch {
          return undefined;
        }
      },
      'first post-setup tx mined',
      180,
      5,
    );
    const { nameRegistry, depositSIPAFactory, registrationSIPAFactory, accountFactory, namePortal, forwardingTable } =
      await RollupSetup.deployNameRegistryStackFor(ctx, l1PollingIntervalMS);
    const priceFeed = await installPriceFeedStub(ctx.deployL1ContractsValues.l1Client, {
      keepExisting: opts.keepPriceFeed,
    });
    const rollupSetup = new RollupSetup(
      ctx,
      fundedAccounts,
      schnorrAccount,
      nameRegistry,
      depositSIPAFactory,
      registrationSIPAFactory,
      accountFactory,
      namePortal,
      forwardingTable,
      priceFeed,
      mode === 'prover',
      opts.proverId,
    );
    return rollupSetup;
  }

  private static async deployNameRegistryStackFor(
    ctx: EndToEndContext,
    pollingInterval: number | undefined,
  ): Promise<{
    nameRegistry: EthAddress;
    depositSIPAFactory: EthAddress;
    registrationSIPAFactory: EthAddress;
    accountFactory: EthAddress;
    namePortal: EthAddress;
    forwardingTable: EthAddress;
  }> {
    const l1Client = ctx.deployL1ContractsValues.l1Client;
    const publicClient = createPublicClient({
      chain: l1Client.chain,
      transport: custom(l1Client.transport),
      pollingInterval,
    });
    const verifier = await deployContract(l1Client, publicClient, MockVerifierAbi, MockVerifierBytecode);
    // The factories pin the table, so it comes first. The deployer owns it and is its beneficiary.
    const forwardingTable = await deployForwardingTable(l1Client, publicClient, {
      owner: l1Client.account.address,
      rollupVersion: BigInt(ctx.deployL1ContractsValues.rollupVersion),
      beneficiary: l1Client.account.address,
      rows: [],
    });
    const accountFactory = await deployOxideAccountFactory(l1Client, publicClient);
    // These e2e paths exercise resolution/deposit, not registration-by-deposit, so no RegistrationController is
    // deployed or blessed.
    const { nameRegistry, namePortal, depositSIPAFactory, registrationSIPAFactory } = await deployNameRegistryStack(
      l1Client,
      publicClient,
      {
        verifier,
        domainOwner: l1Client.account.address,
        forwardingTable,
        accountFactory,
        aztecRegistry: ctx.deployL1ContractsValues.l1ContractAddresses.registryAddress.toString() as Address,
      },
    );
    return {
      nameRegistry: EthAddress.fromString(nameRegistry),
      depositSIPAFactory: EthAddress.fromString(depositSIPAFactory),
      registrationSIPAFactory: EthAddress.fromString(registrationSIPAFactory),
      accountFactory: EthAddress.fromString(accountFactory),
      namePortal: EthAddress.fromString(namePortal),
      forwardingTable: EthAddress.fromString(forwardingTable),
    };
  }

  /** The deposit and the registration SIPA factories, as the deposit subsidies list them. */
  get sipaFactories(): { depositSIPAFactory: Address; registrationSIPAFactory: Address } {
    return {
      depositSIPAFactory: this.depositSIPAFactory.toString() as Address,
      registrationSIPAFactory: this.registrationSIPAFactory.toString() as Address,
    };
  }

  /** The funded passkey test account at `address`, or throw. */
  fundedAccount(address: AztecAddress): PasskeyTestAccountData {
    return findPasskeyTestAccount(this.fundedAccounts, address);
  }

  /** The refund handle of the funded passkey test account at `address`. */
  passkeyAccount(address: AztecAddress): RefundOwner {
    return this.fundedAccount(address).account;
  }

  /**
   * The refund handle of {@link schnorrAccount}. Its address commits to no passkey, so it signs migrations with its
   * master fallback key.
   */
  async schnorrRefundOwner(): Promise<RefundOwner> {
    const { secret, salt, signingKey, address } = this.schnorrAccount;
    const keys = await deriveKeys(secret);
    const accountContract = new SchnorrAccountContract(signingKey);
    const init = await accountContract.getInitializationFunctionAndArgs();
    const instance = await getContractInstanceFromInstantiationParams(await accountContract.getContractArtifact(), {
      constructorArtifact: init?.constructorName,
      constructorArgs: init?.constructorArgs,
      salt,
      publicKeys: keys.publicKeys,
      immutablesHash: await accountContract.getImmutablesHash(),
    });
    if (!instance.address.equals(address)) {
      throw new Error(`Schnorr account preimage hashes to ${instance.address}, expected ${address}`);
    }
    return {
      address,
      publicKeys: keys.publicKeys,
      instance: {
        contractClassId: instance.originalContractClassId,
        salt: instance.salt,
        initializationHash: instance.initializationHash,
        deployer: instance.deployer,
      },
      signer: { kind: 'fallbackKey', fbskM: keys.masterFallbackSecretKey },
    };
  }

  /** The L2 recipient arguments of a deposit refund for {@link schnorrAccount}, in fallback-key mode. */
  async schnorrRefundRecipient(): Promise<{
    l2Recipient: RefundOwner;
    l2RecipientMasterNullifierHidingKey: GrumpkinScalar;
  }> {
    const [l2Recipient, { masterNullifierHidingSecretKey }] = await Promise.all([
      this.schnorrRefundOwner(),
      deriveKeys(this.schnorrAccount.secret),
    ]);
    return { l2Recipient, l2RecipientMasterNullifierHidingKey: masterNullifierHidingSecretKey };
  }

  /** Spend metadata of a note or deposit that {@link schnorrAccount} holds. */
  schnorrSpendMetadata(creationTxHash: TxHash): Promise<SpendMetadata> {
    const { secret, salt, signingKey } = this.schnorrAccount;
    return buildSpendMetadata({ secret, salt, signingKey, creationTxHash });
  }

  /**
   * The L2 recipient arguments of a deposit refund: the passkey handle of the funded account at `l2Recipient` and
   * its master nullifier hiding key. Spread into the `refundFrozenDeposits` / `refundUnprocessedDeposit` args.
   */
  async refundRecipient(
    l2Recipient: AztecAddress,
  ): Promise<{ l2Recipient: RefundOwner; l2RecipientMasterNullifierHidingKey: GrumpkinScalar }> {
    const entry = this.fundedAccount(l2Recipient);
    const { masterNullifierHidingSecretKey } = await deriveKeys(entry.secret);
    return { l2Recipient: entry.account, l2RecipientMasterNullifierHidingKey: masterNullifierHidingSecretKey };
  }

  /** Spend metadata of a note or deposit that the funded account at `owner` holds. */
  spendMetadataFor(owner: AztecAddress, creationTxHash: TxHash): Promise<SpendMetadata> {
    return buildPasskeyTestSpendMetadata(this.fundedAccount(owner), creationTxHash);
  }

  /**
   * Send `numBlocks` no-op L2 txs and wait for the archiver to advance by that many blocks.
   * Used to flush an in-progress block out of the mempool so subsequent reads see it on the chain.
   */
  async advanceL2Block(numBlocks = 1): Promise<void> {
    const { aztecNode, wallet } = this.context;
    const blockNumber = await aztecNode.getBlockNumber();
    for (let i = 0; i < numBlocks; i++) {
      await wallet.sendTx(ExecutionPayload.empty(), { from: this.context.accounts[0] });
    }
    await retryUntil(async () => (await aztecNode.getBlockNumber()) >= blockNumber + numBlocks, 'archive block', 60, 1);
  }

export const RollupSetup = {
  /**
   * Oxide's bridge root, then the name registry stack and a stub of the chain's ETH/USD feed, so anything that prices
   * gas finds an answer. The prover node takes `proverId` from the setup options.
   */
  async create({ proverId, keepPriceFeed, ...opts }: RollupSetupCreateOptions = {}): Promise<RollupSetup> {
    const setup = await BridgeRollupSetup.create(
      proverId ? { ...opts, setupOptions: { ...opts.setupOptions, proverId } } : opts,
    );
    const { nameRegistry, sipaFactory } = await deployNameRegistryStackFor(setup.context);
    const priceFeed = await installPriceFeedStub(setup.context.deployL1ContractsValues.l1Client, {
      keepExisting: keepPriceFeed,
    });
    return Object.assign(setup, { nameRegistry, sipaFactory, priceFeed });
  },
};

async function deployNameRegistryStackFor(
  ctx: EndToEndContext,
): Promise<{ nameRegistry: EthAddress; sipaFactory: EthAddress }> {
  const l1Client = ctx.deployL1ContractsValues.l1Client;
  const publicClient = createPublicClient({
    chain: l1Client.chain,
    transport: custom(l1Client.transport),
    pollingInterval: l1Client.pollingInterval,
  });
  const verifier = await deployContract(l1Client, publicClient, MockVerifierAbi, MockVerifierBytecode);
  // These e2e paths exercise resolution/deposit, not registration-by-deposit, so no RegistrationController is
  // deployed or blessed.
  const { nameRegistry, sipaFactory } = await deployNameRegistryStack(
    l1Client,
    publicClient,
    verifier,
    l1Client.account.address,
  );
  return { nameRegistry: EthAddress.fromString(nameRegistry), sipaFactory: EthAddress.fromString(sipaFactory) };
}
