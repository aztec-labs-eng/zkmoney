import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  RollupSetup as BridgeRollupSetup,
  type RollupSetupCreateOptions as BridgeRollupSetupCreateOptions,
  type RollupRoot,
  type RollupRootContext,
} from '@oxide/end-to-end/dest/src/test_utils/rollup/rollup_setup.js';

import { MockVerifierAbi, MockVerifierBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { deployContract } from '@obsidion/l1-contracts/deploy/deploy_contract.js';
import { deployForwardingTable } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { type Address, createPublicClient, custom } from 'viem';

import { installPriceFeedStub } from '../l1/price_feed_stub.js';

export interface RollupSetupCreateOptions extends BridgeRollupSetupCreateOptions {
  proverId?: EthAddress;
  keepPriceFeed?: boolean;
}

type NameRegistryStack = {
  readonly nameRegistry: EthAddress;
  readonly depositSIPAFactory: EthAddress;
  readonly registrationSIPAFactory: EthAddress;
  readonly accountFactory: EthAddress;
  readonly namePortal: EthAddress;
  readonly forwardingTable: EthAddress;
};

export type RollupPeriphery = NameRegistryStack & {
  readonly sipaFactories: { depositSIPAFactory: Address; registrationSIPAFactory: Address };
  readonly priceFeed: EthAddress;
};

export type AppRollupRoot = RollupRoot &
  RollupPeriphery & {
    teardown(): Promise<void>;
  };

export type RollupSetup = BridgeRollupSetup & AppRollupRoot;

export const RollupSetup = {
  async create({ proverId, keepPriceFeed, ...opts }: RollupSetupCreateOptions = {}): Promise<RollupSetup> {
    const setup = await BridgeRollupSetup.create(
      proverId ? { ...opts, setupOptions: { ...opts.setupOptions, proverId } } : opts,
    );
    return Object.assign(setup, await deployRollupPeriphery(setup.context.deployL1ContractsValues, { keepPriceFeed }));
  },
};

export async function deployRollupPeriphery(
  l1: RollupRootContext['deployL1ContractsValues'],
  { keepPriceFeed }: { keepPriceFeed?: boolean } = {},
): Promise<RollupPeriphery> {
  const stack = await deployNameRegistryStackFor(l1);
  const priceFeed = await installPriceFeedStub(l1.l1Client, { keepExisting: keepPriceFeed });
  const sipaFactories = {
    depositSIPAFactory: stack.depositSIPAFactory.toString() as Address,
    registrationSIPAFactory: stack.registrationSIPAFactory.toString() as Address,
  };
  return { ...stack, sipaFactories, priceFeed };
}

async function deployNameRegistryStackFor({
  l1Client,
  l1ContractAddresses,
  rollupVersion,
}: RollupRootContext['deployL1ContractsValues']): Promise<NameRegistryStack> {
  const publicClient = createPublicClient({
    chain: l1Client.chain,
    transport: custom(l1Client.transport),
    pollingInterval: l1Client.pollingInterval,
  });
  const verifier = await deployContract(l1Client, publicClient, MockVerifierAbi, MockVerifierBytecode);
  const forwardingTable = await deployForwardingTable(l1Client, publicClient, {
    owner: l1Client.account.address,
    rollupVersion: BigInt(rollupVersion),
    beneficiary: l1Client.account.address,
    rows: [],
  });
  const accountFactory = await deployOxideAccountFactory(l1Client, publicClient);
  const { nameRegistry, namePortal, depositSIPAFactory, registrationSIPAFactory } = await deployNameRegistryStack(
    l1Client,
    publicClient,
    {
      verifier,
      domainOwner: l1Client.account.address,
      forwardingTable,
      accountFactory,
      aztecRegistry: l1ContractAddresses.registryAddress.toString() as Address,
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
