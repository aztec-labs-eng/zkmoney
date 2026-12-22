import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { parseUnitId } from '../lib/unit_id.js';

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

export type BridgeGadgets = {
  withdrawalSubsidyEnabled: boolean;
  withdrawalPriceFeedAddress: string;
  withdrawalPriceFeedCodeHash: string;
  withdrawalFee: string;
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
    withdrawalPriceFeedAddress: stringField(seed.withdrawalPriceFeedAddress, 'withdrawalPriceFeedAddress', address),
    withdrawalPriceFeedCodeHash: stringField(seed.withdrawalPriceFeedCodeHash, 'withdrawalPriceFeedCodeHash', bytes32),
    withdrawalFee: stringField(seed.withdrawalFee, 'withdrawalFee', decimal),
    pricing: Object.fromEntries(
      pricingFields.map(field => [field, stringField(pricing[field], `pricing.${field}`, decimal)]),
    ) as WithdrawalPricing,
  };
}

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

export function readBridgeGadgets(environment: string, bridgeId: string): BridgeGadgets {
  const file = bridgeGadgetsSeedFile(environment, bridgeId);
  requireValue(existsSync(file), `missing checked-in bridge gadgets seed: ${file}`);
  return parseBridgeGadgets(parseJson(readFileSync(file), 'bridge gadgets seed'));
}
