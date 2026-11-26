import { loadProject } from 'etherplan';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { oxideRoot, root } from '../lib/commands.js';

type Json = Record<string, unknown>;
type RootIds = { ids: string[]; contracts: Record<string, { salt?: unknown; saltDerivation?: unknown; args?: unknown }> };

// Synthetic inputs for every variable of the roots, and Oxide's root at c6806ecc (before oxide#1678 split it) loaded
// with them: the logical ID of each resource, and the salt and constructor arguments of each contract.
const fixtures = path.join(root, 'src/test/fixtures');
const inputs = JSON.parse(readFileSync(path.join(fixtures, 'root-inputs.json'), 'utf8')) as Json;
const oxide = JSON.parse(readFileSync(path.join(fixtures, 'oxide-c6806ecc-root.json'), 'utf8')) as {
  ids: { id: string }[];
  contracts: RootIds['contracts'];
};
const bridgeKeys = Object.keys(inputs.bridges as Json).sort();

// The logical ID that Etherplan gives a resource of a keyed module instance.
const resourceId = (module: string, key: string, name: string) =>
  `module2_${module.length}_${module}_k${key.length}_${key}_${name}`;

// Loads a root with the inputs that it declares.
async function rootIds(main: string): Promise<RootIds> {
  const declared = new Set(
    [...readFileSync(path.join(path.dirname(main), 'variables.ethp'), 'utf8').matchAll(/^variable "([A-Za-z0-9_]+)"/gm)].map(
      match => match[1]!,
    ),
  );
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-root-reuse-'));
  try {
    const file = path.join(directory, 'root.ethpvars');
    writeFileSync(
      file,
      Object.entries(inputs)
        .filter(([name]) => declared.has(name))
        .map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`)
        .join(''),
    );
    const { spec } = await loadProject(main, { workspace: 'default', varFiles: [file] });
    const ids = spec.modules!.instances.flatMap(instance =>
      Object.values(instance.resources).flatMap(byName => Object.values(byName as Record<string, string>)),
    );
    const contracts = Object.fromEntries(
      spec.contracts.map(contract => [contract.id, { salt: contract.salt, saltDerivation: contract.saltDerivation, args: contract.args }]),
    );
    return { ids, contracts };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Oxide's root took each Portal from its portal module. zk.money's root takes the Portal that the bridges file lists,
// as a value or through the bridge module's external Portal, which is at that address.
const portalRef = /^(?:contracts\.module2_6_portal|externals\.module2_6_bridge)_k[0-9]+_(.+)_portal\.address$/;
function withListedPortals(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withListedPortals);
  const ref = (value as { ref?: unknown } | null)?.ref;
  const key = typeof ref === 'string' ? portalRef.exec(ref)?.[1] : undefined;
  return key === undefined ? value : ((inputs.bridges as Record<string, Json>)[key]!.portal as string);
}

test("zk.money's root and oxide's slim root hold every resource of oxide's earlier root, under its logical IDs", async () => {
  const zk = new Set((await rootIds(path.join(root, 'etherplan/deployment/main.ethp'))).ids);
  const slim = new Set((await rootIds(path.join(oxideRoot, 'etherplan/deployment/main.ethp'))).ids);
  const earlier = new Set(oxide.ids.map(item => item.id));
  assert.equal(earlier.size, 163);
  // The only new resources are the Portals, which zk.money's root reads as externals.
  assert.deepEqual(
    [...zk].filter(id => !earlier.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'portal')}`).sort(),
  );
  assert.deepEqual([...slim].filter(id => !earlier.has(id)), []);
  assert.deepEqual([...earlier].filter(id => !zk.has(id) && !slim.has(id)), []);
  // Both roots read each bridge's underlying token; every other resource is in exactly one root.
  assert.deepEqual(
    [...zk].filter(id => slim.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'underlying')}`).sort(),
  );
});

test("every contract of zk.money's root keeps the salt and the constructor arguments of oxide's earlier root", async () => {
  const zk = await rootIds(path.join(root, 'etherplan/deployment/main.ethp'));
  assert.ok(Object.keys(zk.contracts).length > 0);
  for (const [id, contract] of Object.entries(zk.contracts)) {
    const earlier = oxide.contracts[id];
    assert.ok(earlier, `${id} is not a contract of oxide's root`);
    assert.deepEqual(contract.saltDerivation, earlier.saltDerivation, `${id} salt derivation`);
    assert.equal(contract.salt, earlier.salt, `${id} salt`);
    assert.deepEqual(withListedPortals(contract.args), withListedPortals(earlier.args), `${id} arguments`);
  }
});
