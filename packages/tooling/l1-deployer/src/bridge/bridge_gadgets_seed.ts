import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

// zk.money's settings of the gadgets that its root deploys for one bridge: the withdrawal executors and their
// subsidies. Oxide's bridges file gives the bridge itself.
export type BridgeGadgets = {
  // The withdrawal executor always creates its withdrawal subsidy. When this is false, deployment leaves the pricing of
  // both withdrawal subsidies at zero, so they pay nothing, and the bridge's name row has no deposit subsidy.
  withdrawalSubsidyEnabled: boolean;
  // The ETH/USD feed of the withdrawal subsidies and of the row's deposit subsidy. The chain ID 1 DAI FPC funder also
  // uses it.
  withdrawalPriceFeedAddress: string;
  withdrawalPriceFeedCodeHash: string;
  // The fee, in token base units, that the plain withdrawal executor takes from each withdrawal.
  withdrawalFee: string;
  // The pricing that root apply sets on the withdrawal subsidies, when the withdrawal subsidy is on.
  pricing: WithdrawalPricing;
};

export type WithdrawalPricing = Record<(typeof pricingFields)[number], string>;

const pricingFields = [
  'withdrawalSubsidyStartPriceWei',
  'stablecoinWithdrawalSubsidyStartPriceWei',
  'refundSubsidyStartPriceWei',
  'maxSubsidyPerWithdrawal',
  'maxSubsidyPerStablecoinWithdrawal',
  'maxSubsidyPerRefund',
] as const;

const fields = [
  'withdrawalSubsidyEnabled',
  'withdrawalPriceFeedAddress',
  'withdrawalPriceFeedCodeHash',
  'withdrawalFee',
  'pricing',
];

const exactly = (value: Record<string, unknown>, names: readonly string[], what: string) =>
  requireValue(
    Object.keys(value).length === names.length && names.every(name => name in value),
    `${what} must contain exactly ${names.join(', ')}`,
  );

export function parseBridgeGadgets(value: unknown): BridgeGadgets {
  const seed = record(value, 'bridge gadgets seed');
  exactly(seed, fields, 'bridge gadgets seed');
  requireValue(typeof seed.withdrawalSubsidyEnabled === 'boolean', 'invalid withdrawalSubsidyEnabled');
  const pricing = record(seed.pricing, 'pricing');
  exactly(pricing, pricingFields, 'pricing');
  return {
    withdrawalSubsidyEnabled: seed.withdrawalSubsidyEnabled as boolean,
    // The withdrawal executor's constructor creates a subsidy that needs a feed with code.
    withdrawalPriceFeedAddress: stringField(seed.withdrawalPriceFeedAddress, 'withdrawalPriceFeedAddress', address),
    withdrawalPriceFeedCodeHash: stringField(seed.withdrawalPriceFeedCodeHash, 'withdrawalPriceFeedCodeHash', bytes32),
    withdrawalFee: stringField(seed.withdrawalFee, 'withdrawalFee', decimal),
    pricing: Object.fromEntries(
      pricingFields.map(field => [field, stringField(pricing[field], `pricing.${field}`, decimal)]),
    ) as WithdrawalPricing,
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
