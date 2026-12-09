import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Address, PublicClient } from 'viem';

import { planRowWrites, type RowTarget } from '../names/table_rows.js';

const table = `0x${'1'.repeat(40)}` as Address;
const portal = `0x${'2'.repeat(40)}`;
const factory = `0x${'3'.repeat(40)}`;
const row: RowTarget = {
  token: `0x${'4'.repeat(40)}`,
  portal,
  factories: { [factory]: { sweepTip: '5', beneficiaryFee: '6' } },
};

function client(code: string | undefined, reads: string[] = []): PublicClient {
  return {
    getCode: async () => code,
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.push(functionName);
      if (functionName === '$rows') return portal;
      return [portal, portal, 6n, 5n];
    },
  } as unknown as PublicClient;
}

test('a table that the run has not deployed yet gets every row as a new row, without reading it', async () => {
  const reads: string[] = [];
  const writes = await planRowWrites(client(undefined, reads), table, { dai: row });
  assert.deepEqual(writes, [
    { key: 'dai', row, listed: false, added: [{ sipaFactory: factory, beneficiaryFee: 6n, sweepTip: 5n }] },
  ]);
  assert.deepEqual(reads, []);
});

test('a deployed table that lists the row and its factory needs no write', async () => {
  assert.deepEqual(await planRowWrites(client('0x1234'), table, { dai: row }), []);
});
