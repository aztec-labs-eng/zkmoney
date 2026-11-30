// zk.money's half of the rollup root: the name registry stack and the ETH/USD feed that the periphery reads, on top of
// oxide's bridge root (`@oxide/end-to-end`).
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  RollupSetup as BridgeRollupSetup,
  type RollupSetupCreateOptions as BridgeRollupSetupCreateOptions,
  type RollupRoot,
} from '@oxide/end-to-end/dest/src/test_utils/rollup/rollup_setup.js';

import { MockVerifierAbi, MockVerifierBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { deployContract } from '@obsidion/l1-contracts/deploy/deploy_contract.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { createPublicClient, custom } from 'viem';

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

/** What the periphery fixtures read of a topology root: Oxide's bridge root, the periphery it deployed and its teardown. */
export type AppRollupRoot = RollupRoot & {
  /** The NameRegistry the suite's portals and record reads pin. */
  readonly nameRegistry: EthAddress;
  /** The SIPAFactory the suite's intent implementations are blessed on. */
  readonly sipaFactory: EthAddress;
  /** The chain's ETH/USD feed */
  readonly priceFeed: EthAddress;
  teardown(): Promise<void>;
};

/** The root on upstream's e2e node and anvil. A root on the light node is `LightRollupSetup`. */
export type RollupSetup = BridgeRollupSetup & AppRollupRoot;

export const RollupSetup = {
  /**
   * Oxide's bridge root, then the name registry stack and a stub of the chain's ETH/USD feed, so anything that prices
   * gas finds an answer. The prover node takes `proverId` from the setup options.
   */
  async create({ proverId, keepPriceFeed, ...opts }: RollupSetupCreateOptions = {}): Promise<RollupSetup> {
    const setup = await BridgeRollupSetup.create(
      proverId ? { ...opts, setupOptions: { ...opts.setupOptions, proverId } } : opts,
    );
    return Object.assign(
      setup,
      await deployRollupPeriphery(setup.context.deployL1ContractsValues.l1Client, { keepPriceFeed }),
    );
  },
};

/** The name registry stack and the ETH/USD feed stub that the periphery reads, on the L1 of `l1Client`. */
export async function deployRollupPeriphery(
  l1Client: ExtendedViemWalletClient,
  { keepPriceFeed }: { keepPriceFeed?: boolean } = {},
): Promise<{ nameRegistry: EthAddress; sipaFactory: EthAddress; priceFeed: EthAddress }> {
  const { nameRegistry, sipaFactory } = await deployNameRegistryStackFor(l1Client);
  const priceFeed = await installPriceFeedStub(l1Client, { keepExisting: keepPriceFeed });
  return { nameRegistry, sipaFactory, priceFeed };
}

async function deployNameRegistryStackFor(
  l1Client: ExtendedViemWalletClient,
): Promise<{ nameRegistry: EthAddress; sipaFactory: EthAddress }> {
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
