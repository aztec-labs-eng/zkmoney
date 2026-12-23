import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { environmentsDirectory } from '../lib/commands.js';
import { parseNameCoreSeedDocument } from '../names/name_core.js';

// What the sweep of a SIPA takes from its balance, by SIPA type and row, in the token's base units. A registration
// also pays the fee of its terms, and its row adds nothing to it. The table's beneficiary, the fee jar, receives all of
// it: a row has no tip, so the caller of the sweep receives nothing.
type RowFees = Record<string, Record<string, string>>;

const mainnet: RowFees = {
  deposit: {
    dai: '400000000000000000',
    susds: '384000000000000000',
    steakusdc: '394000000000000000',
    weth: '270000000000000',
  },
  registration: { dai: '0' },
  add_passkey: { dai: '350000000000000000' },
};
const names = { registration: { dai: '0' }, add_passkey: { dai: '350000000000000000' } };
const sepolia: RowFees = { deposit: { dai: '250000000000000000', susds: '250000000000000000' }, ...names };

const rowFees: Record<string, RowFees> = {
  'v6-prod/nc-v6': mainnet,
  'v6-staging/nc': mainnet,
  'v6-dev/nc': {
    deposit: {
      ...sepolia.deposit,
      weth: '170000000000000',
      tsta: '250000000000000000',
      tstb: '250000000000000000',
      tstc: '250000000000000000',
      tstd: '250000000000000000',
    },
    ...names,
  },
  'devnext/nc': sepolia,
  'global-dev/nc': sepolia,
  'dev/nc-standalone-v6': sepolia,
  'dev/example': { deposit: { dai: '250000000000000000' }, ...names },
  'local/example': { deposit: { dai: '250000' }, registration: { dai: '0' }, add_passkey: { dai: '350000' } },
};

test('each row of a checked-in name-core seed takes its fee for the fee jar, and no tip', () => {
  const seeds = path.join(environmentsDirectory(), 'deployments/seeds');
  const checkedIn = readdirSync(seeds).flatMap(environment => {
    const directory = path.join(seeds, environment, 'name-cores');
    return existsSync(directory)
      ? readdirSync(directory).map(file => `${environment}/${file.replace(/\.json$/, '')}`)
      : [];
  });
  assert.deepEqual(checkedIn.sort(), Object.keys(rowFees).sort());
  for (const [name, fees] of Object.entries(rowFees)) {
    const file = path.join(seeds, `${name.replace('/', '/name-cores/')}.json`);
    const { sweepFees } = parseNameCoreSeedDocument(JSON.parse(readFileSync(file, 'utf8')));
    const rows = Object.fromEntries(
      Object.entries(fees).map(([type, byRow]) => [
        type,
        Object.fromEntries(
          Object.entries(byRow).map(([key, beneficiaryFee]) => [key, { sweepTip: '0', beneficiaryFee }]),
        ),
      ]),
    );
    assert.deepEqual(sweepFees, rows, name);
  }
});
