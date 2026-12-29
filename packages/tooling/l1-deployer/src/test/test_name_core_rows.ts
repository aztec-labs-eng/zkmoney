import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { readBridgeGadgets } from '../bridge/bridge_gadgets_seed.js';
import { root } from '../lib/commands.js';
import { seedName } from '../lib/seed_name.js';
import { readAccounts } from '../names/accounts.js';
import { nameCoreInputs } from '../names/name_core.js';
import { hex, portal, sipaFactories, tokenImmutables } from './fixtures.js';
import { depositConfigs, fees, owner, sweepFees, sweepGasCeilings, units } from './name_fixtures.js';

test("a row added to a live name-core's table is not a prerequisite of its repoints, which already ran", async t => {
  const f = units();
  const accounts = readAccounts(f.store, f.accountsRef);
  const seed = { ...fees, sweepGasCeilings, sweepFees, depositConfigs };
  const seedFile = path.join(
    root,
    'environments/deployments/seeds/v6-staging/name-cores',
    `${seedName('v6-staging', 'nc-v1')}.json`,
  );
  const originalExists = fs.existsSync;
  const originalRead = fs.readFileSync;
  t.mock.method(
    fs,
    'existsSync',
    (file: Parameters<typeof existsSync>[0]) => file === seedFile || originalExists(file),
  );
  t.mock.method(fs, 'readFileSync', ((...args: Parameters<typeof readFileSync>) =>
    args[0] === seedFile
      ? Buffer.from(JSON.stringify({ deployment: seed }))
      : originalRead(...args)) as typeof readFileSync);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const previous = f.nameCoreCandidate().contracts;
  const directory = mkdtempSync(path.join(os.tmpdir(), 'oxide-name-core-rows-'));
  writeFileSync(
    path.join(directory, 'cast'),
    `#!/usr/bin/env node
const responses = ${JSON.stringify({
      [`codehash ${seed.feeTokenAddress}`]: seed.feeTokenCodeHash,
      [`call ${portal} GLOBAL_LIMIT()(uint256)`]: '100000000000000000000000 [1e23]',
      [`call ${accounts.contracts.nameRegistry} registrationController()(address)`]: previous.registrationController,
      [`call ${accounts.contracts.nameRegistry} resolver()(address)`]: previous.resolver,
    })};
const key = process.argv.slice(2, process.argv[2] === 'call' ? 5 : 4).join(' ');
if (!(key in responses)) process.exit(2);
console.log(responses[key]);
`,
    { mode: 0o755 },
  );
  // The table is deployed and does not list the row's token yet.
  const rpc = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => (body += chunk));
    request.on('end', () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      const result = { eth_getCode: '0x01', eth_call: `0x${'00'.repeat(32)}` }[method];
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify(
          result === undefined
            ? { jsonrpc: '2.0', id, error: { code: -32601, message: method } }
            : { jsonrpc: '2.0', id, result },
        ),
      );
    });
  });
  await new Promise<void>(resolve => rpc.listen(0, '127.0.0.1', resolve));
  const environment = { PATH: process.env.PATH, ETH_RPC_URL: process.env.ETH_RPC_URL };
  t.after(() => {
    rpc.close();
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    PATH: `${directory}${path.delimiter}${environment.PATH ?? ''}`,
    ETH_RPC_URL: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`,
  });
  const pin = (address: string) => ({
    address,
    salt: hex('0', 64),
    initcodeHash: hex('1', 64),
    codeHash: hex('2', 64),
    created: [],
  });
  const prepare = async (id: string, factories: typeof sipaFactories) => {
    const prepared = await nameCoreInputs(
      'v6-staging',
      id,
      'main',
      {
        variables: { accounts: { main: { owner, existing: null } } },
        identity: { kind: accounts.kind, id: accounts.id, anchorSha256: accounts.anchorSha256 },
        selection: { previous: f.accountsRef },
      } as Parameters<typeof nameCoreInputs>[3],
      { id: 'ftb-v1', variables: { owner } } as unknown as Parameters<typeof nameCoreInputs>[4],
      {
        dai: {
          id: 'brg-dai-v1',
          oxide: { txAmountCap: tokenImmutables.maxNoteAmount },
          gadgets: readBridgeGadgets('v6-staging', 'brg-dai-v6c'),
          variables: { underlyingAddress: seed.feeTokenAddress, portal },
        },
      } as unknown as Parameters<typeof nameCoreInputs>[5],
      f.store,
      {
        pins: {
          depositSIPAFactory: pin(factories.deposit),
          registrationSIPAFactory: pin(factories.registration),
          addPasskeySIPAFactory: pin(factories.add_passkey),
        },
        forwardingTable: hex('a', 40),
        depositSubsidies: {},
      },
    );
    const written = Object.keys(prepared.forwardingRows);
    assert.equal(written.length, 1, 'the run writes the row of the unlisted token');
    return { row: written[0], last: prepared.variables.lastForwardingRow };
  };
  // nc-v1's current revision pointed the NameRegistry at its controller and resolver, with these factories.
  assert.equal((await prepare('nc-v1', sipaFactories)).last, null);
  const moved = await prepare('nc-v1', { ...sipaFactories, deposit: hex('0', 38) + 'f9' });
  assert.equal(moved.last, moved.row);
  const first = await prepare('nc-next', sipaFactories);
  assert.equal(first.last, first.row);
});
