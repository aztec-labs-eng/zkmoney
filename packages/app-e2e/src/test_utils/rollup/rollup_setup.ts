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

export type RollupSetup = BridgeRollupSetup & {
  /** The NameRegistry the suite's portals and record reads pin. */
  readonly nameRegistry: EthAddress;
  /** The SIPAFactory the suite's intent implementations are blessed on. */
  readonly sipaFactory: EthAddress;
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
