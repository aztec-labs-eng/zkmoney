import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { channelUnit } from '../channel/channel_record.js';
import { feesUnit } from '../fees/fees.js';
import {
  forwardingTableInputs,
  forwardingTableUnit,
  parseForwardingTableSeedDocument,
  resolveForwardingTable,
} from '../forwarding_table/forwarding_table.js';
import { root } from '../lib/commands.js';
import { seedName } from '../lib/seed_name.js';
import { type Requires, publishRevision, readRecord, requireAnchor } from '../lib/unit_record.js';
import { type AccountsBody, type AccountsReceipt, accountsUnit, readAccounts } from '../names/accounts.js';
import { requirePermanentContracts } from '../names/common.js';
import {
  handoverFrom,
  nameCoreInputs,
  nameCoreSeed,
  nameCoreSipaFactories,
  nameCoreUnit,
  parseNameCoreSeedDocument,
  planRegistrationFactories,
  readNameCore,
  requireSeedRows,
  targetTableRows,
} from '../names/name_core.js';
import { operatorUnit, resolveOperator } from '../resolver/operator.js';
import {
  addBridge,
  addChannel,
  channelCandidate,
  dependsOn,
  feesCandidate,
  hex,
  l2,
  memoryStore,
  portal,
  sipaFactories,
  tokenImmutables,
} from './fixtures.js';
import { fees, owner, rowFee, sweepFees, units } from './name_fixtures.js';

type Json = Record<string, unknown>;

// A bridge at `bridgePortal`, with its L2 token bound to that Portal.
function bridgeAt(store: ReturnType<typeof memoryStore>, id: string, bridgePortal: string) {
  const base = addBridge(store, `${id}-base`);
  const immutables = base.candidate.l2TokenImmutables as Json;
  return addBridge(store, id, { portal: bridgePortal, l2TokenImmutables: { ...immutables, portal: bridgePortal } });
}

test('a new name-core on retained pipeline accounts uses the recorded services as its before values', async t => {
  const f = units();
  const accounts = readAccounts(f.store, f.accountsRef);
  const seed = { ...fees, sweepFees };
  const seedFile = path.join(
    root,
    'environments/deployments/seeds/v6-staging/name-cores',
    `${seedName('v6-staging', 'nc-next')}.json`,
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
  const directory = mkdtempSync(path.join(os.tmpdir(), 'oxide-name-core-handover-'));
  const environment = { PATH: process.env.PATH, ETH_RPC_URL: process.env.ETH_RPC_URL };
  t.after(() => {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  // The fee token's Portal answers its global limit.
  const fakeCast = (globalLimit: string) => {
    const responses = {
      [`codehash ${seed.feeTokenAddress}`]: seed.feeTokenCodeHash,
      [`call ${portal} GLOBAL_LIMIT()(uint256)`]: globalLimit,
      [`call ${accounts.contracts.nameRegistry} registrationController()(address)`]: previous.registrationController,
      [`call ${accounts.contracts.nameRegistry} resolver()(address)`]: previous.resolver,
    };
    writeFileSync(
      path.join(directory, 'cast'),
      `#!/usr/bin/env node
const responses = ${JSON.stringify(responses)};
const key = process.argv.slice(2, process.argv[2] === 'call' ? 5 : 4).join(' ');
if (!(key in responses)) process.exit(2);
console.log(responses[key]);
`,
      { mode: 0o755 },
    );
  };
  Object.assign(process.env, {
    PATH: `${directory}${path.delimiter}${environment.PATH ?? ''}`,
    ETH_RPC_URL: 'http://127.0.0.1:1',
  });
  const prepare = () => nameCoreInputs(
    'v6-staging',
    'nc-next',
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
        variables: { underlyingAddress: seed.feeTokenAddress, portal },
      },
    } as unknown as Parameters<typeof nameCoreInputs>[5],
    f.store,
    undefined,
  );
  // A registration deposits through the fee token's Portal, so its minimum stays below the Portal's global limit.
  fakeCast(seed.registrationMin);
  await assert.rejects(prepare(), /registration minimum exceeds the global limit of dai/);
  fakeCast('100000000000000000000000 [1e23]');
  const prepared = await prepare();
  assert.equal(prepared.variables.previousRegistrationController, previous.registrationController.toLowerCase());
  assert.equal(prepared.variables.previousResolver, previous.resolver.toLowerCase());
});

test('the name-core seed holds the fee token, the registration terms and the sweep fees', () => {
  const seed = { ...fees, sweepFees };
  const lists = { droppedRegistrationFactories: [] };
  assert.deepEqual(parseNameCoreSeedDocument({ deployment: seed }), { ...seed, ...lists });
  assert.throws(() => parseNameCoreSeedDocument({ deployment: fees }), /missing or unexpected/);
  // A recorded seed can lack the sweep fees.
  assert.deepEqual(parseNameCoreSeedDocument({ deployment: fees }, { recorded: true }), {
    ...fees,
    sweepFees: {},
    ...lists,
  });
  // The sweep fees list each SIPA type by row.
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...seed, sweepFees: { ...sweepFees, updateMetadata: { dai: rowFee('1') } } } }),
    /sweep fees list an unknown SIPA type: updateMetadata/,
  );
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...seed, sweepFees: { deposit: { DAI: rowFee('1') } } } }),
    /deposit sweep fees name an invalid row key: DAI/,
  );
  // The relay vault pays the caller of a sweep, so a checked-in seed lists no tip. A recorded seed can.
  const tipped = { deployment: { ...seed, sweepFees: { deposit: { dai: rowFee('1', '1') } } } };
  assert.throws(() => parseNameCoreSeedDocument(tipped), /deposit sweep fees of row dai must have a sweepTip of 0/);
  assert.deepEqual(parseNameCoreSeedDocument(tipped, { recorded: true }).sweepFees, tipped.deployment.sweepFees);
  // The dropped registration factories are a list of distinct addresses.
  const dropped = hex('1', 40).toLowerCase();
  assert.deepEqual(
    parseNameCoreSeedDocument({ deployment: { ...seed, droppedRegistrationFactories: [hex('1', 40)] } })
      .droppedRegistrationFactories,
    [dropped],
  );
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...seed, droppedRegistrationFactories: [dropped, dropped] } }),
    /lists an address twice/,
  );
  // Sweep fees are per token and SIPA type, so the seed lists them under sweepFees.
  assert.throws(() => parseNameCoreSeedDocument({ deployment: { ...seed, depositFee: '1' } }), /missing or unexpected/);
  assert.throws(() => parseNameCoreSeedDocument({ deployment: { ...seed, owner } }), /missing or unexpected/);
  assert.throws(() => parseNameCoreSeedDocument({ deployment: seed, policies: {} }), /only deployment/);
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...seed, registrationFee: '100' } }),
    /does not deposit an amount into the Portal/,
  );
  assert.throws(() => parseNameCoreSeedDocument({ deployment: { ...seed, registrationMin: '0' } }), /must be positive/);
});

test('every checked-in name-core seed parses', () => {
  const seeds = path.join(root, 'environments/deployments/seeds');
  const files = readdirSync(seeds)
    .map(environment => path.join(seeds, environment, 'name-cores'))
    .filter(directory => existsSync(directory))
    .flatMap(directory => readdirSync(directory).map(file => path.join(directory, file)));
  assert.ok(files.length > 0);
  for (const file of files)
    assert.doesNotThrow(
      () => parseNameCoreSeedDocument(JSON.parse(readFileSync(file, 'utf8'))),
      path.relative(seeds, file),
    );
});

test('a name-core whose record holds deposit subsidies reads, and moves to a revision without them', () => {
  const f = units();
  const { requires, ...candidate } = f.nameCoreCandidate();
  // The fields that an earlier revision recorded, in its seed too.
  const legacySeed = {
    ...candidate.seed,
    sweepGasCeilings: { deposit: '278000', registration: '855000' },
    depositConfigs: { dai: { targetRelayerProfit: '3', maxSubsidyPerOperation: '5', minCreditedAmount: '4' } },
  };
  const ref = f.store.addRecord(nameCoreUnit, 'nc-v1', {
    ...candidate,
    requires: { ...requires, channel: dependsOn(f.store, 'identity', f.channelRef) },
    depositSubsidies: { dai: hex('6', 40) },
    seed: legacySeed,
    calls: { setDepositConfig_dai: ['3', '5', '4'], setSweepGasCeiling_dai_deposit: [true, '278000'] },
  });
  const seed = { ...fees, sweepFees, droppedRegistrationFactories: [] };
  assert.deepEqual(nameCoreSeed(readNameCore(f.store, ref)), seed);
  // A checked-in seed must not hold these fields.
  assert.throws(() => parseNameCoreSeedDocument({ deployment: legacySeed }), /missing or unexpected/);
  const next = publishRevision(f.store, nameCoreUnit, 'nc-v1', { ...candidate, requires });
  assert.equal(next.published, true);
  assert.deepEqual(next.record.previous, ref);
  assert.equal('depositSubsidies' in next.record, false);
  assert.equal(next.record.requires.channel, undefined);
});

test('accounts keep their owner for life', () => {
  const f = units();
  const current = { ref: f.accountsRef, etag: '', record: f.store.read(f.accountsRef.path) } as never;
  requireAnchor(accountsUnit, current, { owner, domainOwner: owner } as AccountsBody, {});
  assert.throws(
    () => requireAnchor(accountsUnit, current, { owner: hex('1', 40), domainOwner: owner } as AccountsBody, {}),
    /owner is fixed for acc-v1; a new value needs a new accounts ID/,
  );
});

test('a name-core run reads only the fields it needs from its previous revision', () => {
  const f = units();
  // A revision that the earlier name-core code recorded links the table and has other contracts.
  const { depositSIPAFactory: _d, registrationSIPAFactory: _r, addPasskeySIPAFactory: _a, ...earlierContracts } =
    f.nameCoreCandidate().contracts;
  const earlier = f.store.addRecord(
    nameCoreUnit,
    'nc-v0',
    f.nameCoreCandidate(f.accountsRef, {
      requires: {
        accounts: dependsOn(f.store, 'identity', f.accountsRef),
        forwardingTable: dependsOn(f.store, 'exact', f.tableRef),
      },
      forwardingTable: hex('7', 39) + 'a',
      sipaFactoryGeneration: 0,
      seed: fees,
      registrationFactories: undefined,
      contracts: { ...earlierContracts, sipaFactory: hex('0', 39) + '2', userOpSIPA: hex('0', 38) + '1d' },
    }),
  );
  const previous = f.store.read(earlier.path) as never as Parameters<typeof nameCoreSipaFactories>[0];
  const record = nameCoreUnit.parseBody(previous as never, { requires: (previous as { requires: Requires }).requires } as never);
  assert.equal(record.contracts.registrationSIPAFactory, undefined);
  // It has no whitelist, so the plan starts as on a first deployment.
  assert.equal(record.registrationFactories, undefined);
  // A unit that needs the SIPA factories does not take it.
  assert.throws(() => nameCoreSipaFactories(record as never), /records no SIPA factory and implementation of each type/);
});

test('name-core stays on its accounts and owner, and binds the bridge of each row', () => {
  const f = units();
  const moved = publishRevision(
    f.store,
    nameCoreUnit,
    'nc-v1',
    f.nameCoreCandidate(f.accountsRef, {
      contracts: { ...f.nameCoreCandidate().contracts, depositSIPA: hex('3', 40) },
    }),
  );
  assert.equal(moved.published, true);
  assert.deepEqual(Object.keys(moved.record.requires), ['accounts', 'forwardingTable', 'bridge:dai']);
  assert.equal(moved.record.requires['bridge:dai']?.pin, 'identity');
  // Its SIPA factories pin the table, which is fixed for its ID, so any revision of the table serves.
  assert.equal(moved.record.requires.forwardingTable?.pin, 'identity');
  // A new row, for example a new token, is a new name-core revision under the same ID.
  const susds = bridgeAt(f.store, 'brg-susds-v1', hex('3', 40));
  assert.equal(
    publishRevision(
      f.store,
      nameCoreUnit,
      'nc-v1',
      f.nameCoreCandidate(f.accountsRef, {}, { dai: f.bridge.ref, susds: susds.ref }),
    ).published,
    true,
  );

  const otherAccounts = f.store.addRecord(accountsUnit, 'acc-v2', f.accountsCandidate());
  assert.throws(
    () => publishRevision(f.store, nameCoreUnit, 'nc-v1', f.nameCoreCandidate(otherAccounts)),
    /accounts is fixed for nc-v1; a new value needs a new name core ID/,
  );
  assert.throws(
    () => publishRevision(f.store, nameCoreUnit, 'nc-v1', f.nameCoreCandidate(f.accountsRef, { owner: hex('c', 40) })),
    /initialBeneficiary is fixed for nc-v1/,
  );
});

test('a new forwarding table starts with its owner as the beneficiary, and a deployed table keeps its first one', () => {
  const f = units();
  const jar = hex('e', 40);
  const bridges = { dai: {} } as unknown as Parameters<typeof forwardingTableInputs>[4];
  const inputs = (id: string, selected = bridges) =>
    forwardingTableInputs('v6-staging', id, owner, l2.rollupVersion, selected, f.store, jar);
  const created = inputs('ftb-v2');
  assert.equal(created.variables.initialBeneficiary, owner.toLowerCase());
  assert.equal(created.variables.previousBeneficiary, owner.toLowerCase());
  assert.equal(created.evidence.beneficiary, jar);
  const deployed = f.tableCandidate();
  assert.notEqual(deployed.initialBeneficiary, owner.toLowerCase());
  assert.equal(inputs('ftb-v1').variables.initialBeneficiary, deployed.initialBeneficiary);
  assert.throws(() => inputs('ftb-v2', {}), /beneficiary row dai has no selected bridge/);
});

test("the forwarding-table seed names the beneficiary row, whose bridge the table's record requires", () => {
  assert.deepEqual(parseForwardingTableSeedDocument({ beneficiaryRow: 'dai' }), { beneficiaryRow: 'dai' });
  // Name-core holds the rows and their fees; the seed names a row, not an address.
  assert.throws(
    () => parseForwardingTableSeedDocument({ beneficiaryRow: 'dai', rows: { dai: { factories: {} } } }),
    /must contain only beneficiaryRow/,
  );
  assert.throws(() => parseForwardingTableSeedDocument({ beneficiary: hex('b', 40) }), /must contain only beneficiaryRow/);
  // The table reads only the bridge of its beneficiary row.
  const f = units();
  const resolved = resolveForwardingTable(f.store, { beneficiaryRow: 'dai' }, { dai: f.bridge.ref });
  assert.deepEqual(Object.keys(resolved.requires), ['bridge:dai']);
  assert.throws(
    () => resolveForwardingTable(f.store, { beneficiaryRow: 'dai' }, { usdc: f.bridge.ref }),
    /the bridges of the run have no beneficiary row dai/,
  );
});

test('a forwarding table keeps its address and beneficiary row, and only its beneficiary moves', () => {
  const f = units();
  // The constructor inputs, the table address and the beneficiary row are fixed for the ID.
  for (const [field, value] of [
    ['owner', hex('2', 40)],
    ['rollupVersion', '7'],
    ['initialBeneficiary', hex('c', 40)],
    ['table', hex('9', 40)],
  ] as const) {
    assert.throws(
      () => publishRevision(f.store, forwardingTableUnit, 'ftb-v1', f.tableCandidate({ [field]: value })),
      new RegExp(`${field} is fixed for ftb-v1; a new value needs a new forwarding table ID`),
    );
  }
  const susds = bridgeAt(f.store, 'brg-susds-v1', hex('3', 40));
  assert.throws(
    () =>
      publishRevision(f.store, forwardingTableUnit, 'ftb-v1', {
        ...f.tableCandidate({ beneficiaryRow: 'susds' }),
        requires: { 'bridge:susds': dependsOn(f.store, 'identity', susds.ref) },
      }),
    /beneficiaryRow is fixed for ftb-v1/,
  );
  // The beneficiary can move, also to the jar of fees that the table requires.
  assert.equal(
    publishRevision(f.store, forwardingTableUnit, 'ftb-v1', f.tableCandidate({ beneficiary: hex('c', 40) })).published,
    true,
  );
  const feesRef = f.store.addRecord(feesUnit, 'fee-v1', feesCandidate());
  const withFees = f.tableCandidate({ beneficiary: hex('8', 40), calls: { setBeneficiary: hex('8', 40) } });
  assert.equal(
    publishRevision(f.store, forwardingTableUnit, 'ftb-v1', {
      ...withFees,
      requires: { ...withFees.requires, fees: dependsOn(f.store, 'identity', feesRef) },
    }).published,
    true,
  );
  assert.throws(
    () =>
      publishRevision(f.store, forwardingTableUnit, 'ftb-v1', {
        ...withFees,
        requires: { ...withFees.requires, fees: dependsOn(f.store, 'exact', feesRef) },
      }),
    /requires.fees must be an identity dependency on a fees/,
  );
  // The table requires only the bridge of its beneficiary row and the fees whose jar it pays.
  assert.throws(
    () =>
      publishRevision(f.store, forwardingTableUnit, 'ftb-v1', {
        ...f.tableCandidate(),
        requires: { ...f.tableCandidate().requires, 'bridge:susds': dependsOn(f.store, 'identity', susds.ref) },
      }),
    /a forwarding table requires only the bridge of its beneficiary row/,
  );
});

test('an operator stays on its accounts and operator address, and follows name-core, table and channel', () => {
  const f = units();
  const resolved = resolveOperator(f.store, f.accountsRef, f.nameCoreRef, f.tableRef, f.channelRef);
  assert.equal(resolved.requires.nameCore?.pin, 'exact');
  assert.equal(resolved.requires.forwardingTable?.id, 'ftb-v1');
  const candidate = (requires: typeof resolved.requires, values: Json = {}) => ({
    stage: 'deployed',
    requires,
    operator: owner,
    entry: {
      publicKey: { x: '1', y: '2' },
      l2Address: hex('a', 64),
      url: 'https://rop-v1.example/x',
      forwardingTable: hex('7', 39) + 'a',
    },
    ...values,
  });
  publishRevision(f.store, operatorUnit, 'rop-v1', candidate(resolved.requires));
  // A name-core revision whose factories pin a new table moves the operator to that table.
  const table = f.store.addRecord(forwardingTableUnit, 'ftb-v2', f.tableCandidate({ table: hex('7', 39) + 'b' }));
  const core = f.store.addRecord(
    nameCoreUnit,
    'nc-v1',
    f.nameCoreCandidate(
      f.accountsRef,
      { contracts: { ...f.nameCoreCandidate().contracts, depositSIPAFactory: hex('9', 40) } },
      undefined,
      table,
    ),
    { previous: f.nameCoreRef },
  );
  assert.throws(
    () => resolveOperator(f.store, f.accountsRef, core, f.tableRef, f.channelRef),
    /the SIPA factories of name-core pin another forwarding table/,
  );
  const moved = resolveOperator(f.store, f.accountsRef, core, table, f.channelRef);
  assert.equal(publishRevision(f.store, operatorUnit, 'rop-v1', candidate(moved.requires)).published, true);
  assert.throws(
    () => publishRevision(f.store, operatorUnit, 'rop-v1', candidate(moved.requires, { operator: hex('2', 40) })),
    /operator is fixed for rop-v1/,
  );

  const otherAccounts = f.store.addRecord(accountsUnit, 'acc-v2', f.accountsCandidate());
  assert.throws(
    () => resolveOperator(f.store, otherAccounts, f.nameCoreRef, f.tableRef, f.channelRef),
    /name-core is bound to other accounts/,
  );

  const otherL2 = addChannel(f.store, 'chn-v2', { rollupVersion: '7', rollup: hex('3', 40) });
  assert.throws(
    () => resolveOperator(f.store, f.accountsRef, f.nameCoreRef, f.tableRef, otherL2),
    /channel is on another L2/,
  );
  // An entry from before the forwarding table names the Portal in the same slot; it reads as the table.
  assert.equal(
    operatorUnit.parseBody(
      {
        operator: owner,
        entry: {
          publicKey: { x: '1', y: '2' },
          l2Address: hex('a', 64),
          url: 'https://x.example/y',
          oxidePortal: portal,
        },
      },
      {
        kind: 'operator',
        id: 'rop-v0',
        environment: 'v6-staging',
        stage: 'deployed',
        previous: null,
        requires: {
          accounts: resolved.requires.accounts!,
          nameCore: resolved.requires.nameCore!,
          bridge: dependsOn(f.store, 'identity', f.bridge.ref),
          channel: resolved.requires.channel!,
        },
      },
    ).entry.forwardingTable,
    portal,
  );
});

test('a channel ID stays on one L2', () => {
  const f = units();
  assert.throws(
    () =>
      publishRevision(
        f.store,
        channelUnit,
        'chn-v1',
        channelCandidate({ rollupVersion: '7', rollup: hex('3', 40) }) as never,
      ),
    /rollupVersion, rollup are fixed for chn-v1; a new value needs a new channel ID/,
  );
});

test('an accounts plan deploys the NameRegistry and account factory once and never moves them', () => {
  const planned = (id: string, action: string, previousAddress: string | null) => ({
    id,
    action,
    address: hex('2', 40),
    observation: { stateComparison: { previousAddress } },
  });
  requirePermanentContracts('accounts', [
    planned('contract:nameRegistry', 'deploy', null),
    planned('contract:accountFactory', 'deploy', null),
  ]);
  requirePermanentContracts('accounts', [planned('contract:nameRegistry', 'reuse', hex('1', 40))]);
  requirePermanentContracts('accounts', [planned('contract:accountMetadataRegistry', 'deploy', hex('1', 40))]);
  for (const id of ['contract:nameRegistry', 'contract:accountFactory']) {
    assert.throws(
      () => requirePermanentContracts('accounts', [planned(id, 'deploy', hex('1', 40))]),
      new RegExp(`${id} would move from 0x1{40} to 0x2{40}; .* needs a new accounts ID`),
    );
  }
});

test('a forwarding-table plan deploys the table once and never moves it', () => {
  const planned = (action: string, previousAddress: string | null) => ({
    id: 'contract:forwardingTable',
    action,
    address: hex('2', 40),
    observation: { stateComparison: { previousAddress } },
  });
  requirePermanentContracts('forwarding-table', [planned('deploy', null)]);
  requirePermanentContracts('forwarding-table', [planned('reuse', hex('1', 40))]);
  assert.throws(
    () => requirePermanentContracts('forwarding-table', [planned('deploy', hex('1', 40))]),
    /contract:forwardingTable would move from 0x1{40} to 0x2{40}; every SIPA factory pins the table/,
  );
});

test("name-core lists its factory of each SIPA type on each row, with the seed's fees", () => {
  const rows = {
    dai: { bridge: 'brg-dai-v1', token: hex('5', 40), portal },
    susds: { bridge: 'brg-susds-v1', token: hex('4', 40), portal: hex('3', 40) },
  };
  const fees = { ...sweepFees, deposit: { ...sweepFees.deposit, susds: rowFee('3') } };
  assert.deepEqual(targetTableRows(rows, fees, sipaFactories), {
    dai: {
      ...rows.dai,
      factories: {
        [sipaFactories.deposit]: { sipaType: 'deposit', ...rowFee('1') },
        [sipaFactories.registration]: { sipaType: 'registration', ...rowFee('2') },
      },
    },
    // A row lists only the SIPA types that the seed lists fees for.
    susds: { ...rows.susds, factories: { [sipaFactories.deposit]: { sipaType: 'deposit', ...rowFee('3') } } },
  });
});

test('the name-core seed rows are the bridges of the run, and any row can charge a beneficiary fee', () => {
  const seed = parseNameCoreSeedDocument({ deployment: { ...fees, sweepFees } });
  const dai = { token: fees.feeTokenAddress };
  requireSeedRows(seed, { dai });
  assert.throws(
    () => requireSeedRows(seed, { dai, susds: { token: hex('4', 40) } }),
    /the name-core seed rows \(dai\) differ from the bridges of the run \(dai, susds\)/,
  );
  // Registrations settle in the fee token, so its row lists registration fees.
  assert.throws(
    () => requireSeedRows({ ...seed, sweepFees: { deposit: sweepFees.deposit } }, { dai }),
    /row dai has the fee token, so the seed must list its registration fees/,
  );
  // The table pays the jar of the run's fees, which takes every token, so a row other than the fee token's can charge.
  const charged = { ...sweepFees, deposit: { dai: rowFee('1'), susds: rowFee('5') } };
  requireSeedRows({ ...seed, sweepFees: charged }, { dai, susds: { token: hex('4', 40) } });
});

test('the controller whitelist keeps the registration factories of pending registrations', () => {
  const lower = (value: string) => value.toLowerCase();
  const registration = lower(hex('2', 40));
  const earlier = lower(hex('3', 40));
  const older = lower(hex('4', 40));
  const plan = (previous: string[] | undefined, dropped: string[] = []) =>
    planRegistrationFactories({ previous, registrationFactory: registration, droppedFactories: dropped });
  // A first revision allows only its registration factory.
  assert.deepEqual(plan(undefined), { whitelist: [registration], dropped: [] });
  // A new registration factory joins the whitelist, which keeps the earlier factories.
  const grown = plan([earlier, older]);
  assert.deepEqual(grown, { whitelist: [registration, earlier, older].sort(), dropped: [] });
  // A drop leaves the whitelist, and the owner removes it.
  assert.deepEqual(plan(grown.whitelist, [older]), { whitelist: [registration, earlier].sort(), dropped: [older] });
  // The current registration factory cannot leave the whitelist.
  assert.throws(() => plan(undefined, [registration]), /drops the current registration factory/);
});

test('a new name-core ID keeps the whitelist of the name-core it takes the NameRegistry over from', () => {
  const f = units();
  const accounts = readRecord(f.store, accountsUnit, f.accountsRef) as AccountsReceipt;
  const controller = f.nameCoreCandidate().contracts.registrationController.toLowerCase();
  const resolver = f.nameCoreCandidate().contracts.resolver.toLowerCase();
  assert.deepEqual(handoverFrom(f.store, accounts, controller, resolver), {
    calls: { setRegistrationController: controller, setResolver: resolver },
    registrationFactories: [sipaFactories.registration.toLowerCase()],
  });
});
