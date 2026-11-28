// zk.money's half of the rollup root: the name registry stack and the ETH/USD feed that the periphery reads, on top of
// oxide's bridge root (`@oxide/end-to-end`).
import type { EndToEndContext } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  RollupSetup as BridgeRollupSetup,
  type RollupSetupCreateOptions as BridgeRollupSetupCreateOptions,
} from '@oxide/end-to-end/dest/src/test_utils/rollup/rollup_setup.js';

import { MockVerifierAbi, MockVerifierBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { deployContract } from '@obsidion/l1-contracts/deploy/deploy_contract.js';
import { deployForwardingTable } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { type Address, createPublicClient, custom } from 'viem';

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

type NameRegistryStack = {
  /** The NameRegistry the suite's portals and record reads pin. */
  readonly nameRegistry: EthAddress;
  /** The deposit SIPA factory that the suite's deposit subsidies list. */
  readonly depositSIPAFactory: EthAddress;
  /** The registration SIPA factory that the suite's deposit subsidies list. */
  readonly registrationSIPAFactory: EthAddress;
  /** The account factory whose accounts the registration factory registers. */
  readonly accountFactory: EthAddress;
  /** The NamePortal that the registration factory notifies L2 through. */
  readonly namePortal: EthAddress;
  /** The forwarding table that both factories pin. It has no rows; a suite lists its portals with `addRow`. */
  readonly forwardingTable: EthAddress;
};

export type RollupSetup = BridgeRollupSetup &
  NameRegistryStack & {
    /** The deposit and the registration SIPA factories, as the deposit subsidies list them. */
    readonly sipaFactories: { depositSIPAFactory: Address; registrationSIPAFactory: Address };
    /** The chain's ETH/USD feed */
    readonly priceFeed: EthAddress;
  };

export const RollupSetup = {
  /**
   * Oxide's bridge root, then the name registry stack and a stub of the chain's ETH/USD feed, so anything that prices
   * gas finds an answer. The prover node takes `proverId` from the setup options.
   */
  async create({ proverId, keepPriceFeed, ...opts }: RollupSetupCreateOptions = {}): Promise<RollupSetup> {
    const setup = await BridgeRollupSetup.create(
      proverId ? { ...opts, setupOptions: { ...opts.setupOptions, proverId } } : opts,
    );
    const stack = await deployNameRegistryStackFor(setup.context);
    const priceFeed = await installPriceFeedStub(setup.context.deployL1ContractsValues.l1Client, {
      keepExisting: keepPriceFeed,
    });
    const sipaFactories = {
      depositSIPAFactory: stack.depositSIPAFactory.toString() as Address,
      registrationSIPAFactory: stack.registrationSIPAFactory.toString() as Address,
    };
    return Object.assign(setup, { ...stack, sipaFactories, priceFeed });
  },
};

async function deployNameRegistryStackFor(ctx: EndToEndContext): Promise<NameRegistryStack> {
  const l1Client = ctx.deployL1ContractsValues.l1Client;
  const publicClient = createPublicClient({
    chain: l1Client.chain,
    transport: custom(l1Client.transport),
    pollingInterval: l1Client.pollingInterval,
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
