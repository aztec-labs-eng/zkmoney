import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

// zk.money's settings of the gadgets that its root deploys for one bridge: the withdrawal executors and the FPC funder.
// Oxide's bridges file gives the bridge itself.
export type BridgeGadgets = {
  // The ETH/USD feed of the stablecoin withdrawal executor. The chain ID 1 DAI FPC funder also uses it.
  withdrawalPriceFeedAddress: string;
  withdrawalPriceFeedCodeHash: string;
  // The fee, in token base units, that the plain withdrawal executor takes from each withdrawal.
  withdrawalFee: string;
};

const fields = ['withdrawalPriceFeedAddress', 'withdrawalPriceFeedCodeHash', 'withdrawalFee'];

export function parseBridgeGadgets(value: unknown): BridgeGadgets {
  const seed = record(value, 'bridge gadgets seed');
  requireValue(
    Object.keys(seed).length === fields.length && fields.every(name => name in seed),
    `bridge gadgets seed must contain exactly ${fields.join(', ')}`,
  );
  return {
    withdrawalPriceFeedAddress: stringField(seed.withdrawalPriceFeedAddress, 'withdrawalPriceFeedAddress', address),
    withdrawalPriceFeedCodeHash: stringField(seed.withdrawalPriceFeedCodeHash, 'withdrawalPriceFeedCodeHash', bytes32),
    withdrawalFee: stringField(seed.withdrawalFee, 'withdrawalFee', decimal),
  };
}

// The checked-in seed of the gadgets of bridge `bridgeId` in `environment`, beside its ClaimFPC seed.
export function bridgeGadgetsSeedFile(environment: string, bridgeId: string): string {
  stringField(environment, 'environment', environmentName);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'bridge-gadgets',
    `${seedName(environment, parseUnitId('bridge', bridgeId))}.json`,
  );
}

// zk.money deploys gadgets only for a bridge that has a gadgets seed.
export function readBridgeGadgets(environment: string, bridgeId: string): BridgeGadgets {
  const file = bridgeGadgetsSeedFile(environment, bridgeId);
  requireValue(existsSync(file), `missing checked-in bridge gadgets seed: ${file}`);
  return parseBridgeGadgets(parseJson(readFileSync(file), 'bridge gadgets seed'));
}
