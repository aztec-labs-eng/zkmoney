import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { RelayStats } from './relay.js';
import { relayReadings } from './relay_readings.js';

const MODULE = new URL('../../../../iac/modules/oxide-periphery/l1-observer/', import.meta.url);

const FULL: RelayStats = {
  balances: { relay: 4_000, feeJuice: 5_000 },
  funding: {
    vaultRemainder: 12.5,
    feePoolBalance: 130_000,
    funders: [
      { funder: 'fee_juice', available: 600, timeLeftSeconds: 86_400 },
      { funder: 'relay', available: 0, timeLeftSeconds: 0 },
    ],
  },
  requests: {
    requested: 9,
    run: 7,
    claimed: 6,
    expired: 2,
    refunded: 1,
    pending: 3,
    pendingOldestAgeSeconds: 120,
    unrefunded: 1,
    locked: 8.5,
    cost: 4.25,
  },
  fees: { jar: [{ symbol: 'DAI', amount: 30 }], feePool: 250, feeAssetPerUsd: 125 },
};

describe('relayReadings', () => {
  it('lists each reading of a label with its value', () => {
    const rows = relayReadings(new Map([['v1', FULL]])).map(({ reading, label, value, ...dimensions }) =>
      [label, reading, ...Object.values(dimensions), value].join(' '),
    );

    expect(rows).toEqual([
      'v1 relay_balance 4000',
      'v1 fee_juice 5000',
      'v1 vault_remainder 12.5',
      'v1 fee_pool 130000',
      'v1 funder_available fee_juice 600',
      'v1 funder_time_left fee_juice 86400',
      'v1 funder_available relay 0',
      'v1 funder_time_left relay 0',
      'v1 requests requested 9',
      'v1 requests run 7',
      'v1 requests claimed 6',
      'v1 requests expired 2',
      'v1 requests refunded 1',
      'v1 requests_pending 3',
      'v1 requests_pending_oldest_age 120',
      'v1 requests_unrefunded 1',
      'v1 requests_locked 8.5',
      'v1 relay_cost 4.25',
      'v1 fee_pool_inflow 250',
      'v1 fee_jar_inflow DAI 30',
      'v1 fee_asset_per_usd 125',
    ]);
  });

  it('gives each reading exactly the dimensions of its metric filter', () => {
    const filters = JSON.parse(readFileSync(new URL('relay_readings.json', MODULE), 'utf8'));
    const logged = relayReadings(new Map([['v1', FULL]])).map(({ reading, value: _, ...dimensions }) => [
      reading,
      Object.keys(dimensions).sort(),
    ]);

    expect(Object.fromEntries(logged)).toEqual(filters);
  });

  it('lists nothing for a reading that is absent, so that no metric shows it as zero', () => {
    const stats = new Map<string, RelayStats>([
      ['v1', {}],
      ['v2', { fees: { jar: [], feePool: 0 } }],
    ]);

    expect(relayReadings(stats)).toEqual([{ reading: 'fee_pool_inflow', label: 'v2', value: 0 }]);
  });

  it('writes no value in exponent form', () => {
    const [reading] = relayReadings(new Map([['v1', { balances: { relay: 1e-18, feeJuice: 0 } }]]));

    expect(JSON.stringify(reading.value)).toBe('0');
  });
});
