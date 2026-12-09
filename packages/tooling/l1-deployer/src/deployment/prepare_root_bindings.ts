import {
  type Client,
  type ParsedSpec,
  type PreparedResource,
  type StateFile,
  executionWaves,
  transactionFor,
  verifyResource,
} from 'etherplan';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Hex, createPublicClient, getContractAddress, http } from 'viem';

import { publishL2Broadcaster } from '../channel/deploy_l2_broadcaster.js';
import { type FeaturePins, readFeaturePin, withPinFork } from '../feature/feature_pins.js';
import {
  bytes32,
  cleanCommit,
  parseJson,
  record,
  requireIgnoredOutput,
  requireValue,
  run,
  stringField,
} from '../lib/commands.js';
import { l1Rpc } from '../lib/l2.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { ethpvars, writeJson } from '../names/common.js';
import { playgroundPlanInputs, playgroundSelection } from './playground_recipe.js';
import {
  moduleContractAddresses,
  prepareRootInputs,
  rootBridgesFile,
  rootInputs,
  rootResources,
  rootSelection,
} from './prepare_root_inputs.js';
import { readRootState } from './root_result.js';

export const anvilKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const featureModules = ['across', 'cctp', 'swap', 'migration', 'multistep', 'sky'];

// The pins of the feature modules and of the name-core module, by module key.
type RootPins = { features: Record<string, FeaturePins>; nameCores: Record<string, FeaturePins> };

const same = (a: unknown, b: unknown) => String(a ?? null).toLowerCase() === String(b ?? null).toLowerCase();

// The pin group of a module instance of the root.
function pinGroup(instance: { path: readonly unknown[] }): keyof RootPins | undefined {
  const module = String(instance.path[0]);
  return module === 'nameCore' ? 'nameCores' : featureModules.includes(module) ? 'features' : undefined;
}

// The pin targets of the root: its feature and name-core contracts with a pinned runtime. Oxide pins the Portals.
function pinTargets(spec: ParsedSpec, resources: PreparedResource[]) {
  const instances = spec.modules!.instances;
  const pinnedModules = instances.filter(item => item.path.length === 2 && pinGroup(item) !== undefined);
  const pinnedIds = pinnedModules
    .flatMap(item => Object.values(item.resources.contract ?? {}))
    .filter(id =>
      resources.some(item => item.id === id && item.kind === 'contract' && item.creationProofMode === 'pinned-runtime'),
    );
  return { pinnedModules, pinnedIds };
}

// The pins of a root whose pin targets are all retained. A target is retained when the completed root state has it
// at the same address, with the same salt and initcode. A pinned parent must also have the same factory and the same
// children of its constructor. Etherplan proved these code hashes when the apply completed, and its plan compares
// the live code with them again. If one target is not retained, this gives no pins and the fork measures all.
export function retainedRootPins(
  spec: ParsedSpec,
  resources: PreparedResource[],
  state: StateFile | null,
  chain: StateFile['chain'],
): RootPins | undefined {
  if (!state || state.chain.id !== chain.id || !same(state.chain.genesisHash, chain.genesisHash)) return undefined;
  const { pinnedModules, pinnedIds } = pinTargets(spec, resources);
  const saved = state.resources as Record<string, StateFile['resources'][keyof StateFile['resources']] | undefined>;
  const retained = (id: string) => {
    const resource = resources.find(item => item.id === id);
    const record = saved[id];
    return resource?.kind === 'contract' &&
      record?.codeHash &&
      same(record.address, resource.address) &&
      same(record.salt, resource.salt) &&
      same(record.initcodeHash, resource.initcodeHash)
      ? { resource, proof: record.creationProof, codeHash: record.codeHash.toLowerCase() }
      : undefined;
  };
  const pins: RootPins = { features: {}, nameCores: {} };
  for (const instance of pinnedModules) {
    const modulePins = (pins[pinGroup(instance)!][(instance.path[1] as { key: string }).key] ??= {});
    for (const [name, id] of Object.entries(instance.resources.contract ?? {})) {
      if (!pinnedIds.includes(id)) continue;
      const found = retained(id);
      if (!found) return undefined;
      const { resource, proof } = found;
      const { salt, initcodeHash } = resource;
      const declared = resource.createdCode ?? [];
      if (
        !salt ||
        !initcodeHash ||
        proof?.kind !== 'create2' ||
        proof.method !== 'pinned-runtime' ||
        !same(proof.factory.address, resource.factory?.address) ||
        !same(proof.factory.codeHash, resource.factory?.codeHash) ||
        proof.createdCode.length !== declared.length ||
        !proof.createdCode.every(
          (child, index) =>
            child.getter === declared[index]!.getter &&
            child.createNonce === declared[index]!.createNonce &&
            same(child.address, getContractAddress({ from: resource.address, nonce: BigInt(child.createNonce) })),
        )
      )
        return undefined;
      modulePins[name] = {
        address: resource.address,
        salt,
        initcodeHash,
        codeHash: found.codeHash,
        created: proof.createdCode.map(({ getter, createNonce, address, codeHash }) => ({
          getter,
          createNonce,
          address: address.toLowerCase(),
          codeHash: codeHash.toLowerCase(),
        })),
      };
    }
  }
  return pins;
}

// Execute only the prerequisites of pinned parents, on the throwaway chain. Etherplan supplies
// resource resolution and execution order. It also verifies existing code before any measured hash becomes a pin.
export async function measureRootPins(
  spec: ParsedSpec,
  resources: PreparedResource[],
  owner: string,
  rpc: string,
): Promise<RootPins> {
  const { pinnedModules, pinnedIds } = pinTargets(spec, resources);
  const targets = pinnedIds;
  const required = new Set<string>();
  const include = (id: string) => {
    if (required.has(id)) return;
    const resource = resources.find(item => item.id === id);
    requireValue(resource, `missing pin prerequisite ${id}`);
    required.add(id);
    resource.dependencies.forEach(include);
  };
  targets.forEach(include);
  const ordered = executionWaves(resources.map(item => ({ ...item, action: 'verify' as const })));
  requireValue(ordered.deferred.length === 0, 'root pin prerequisites cannot be ordered');
  // Etherplan and the deployer pin different viem versions; their public RPC methods have the same wire contract.
  const client = createPublicClient({ transport: http(rpc) }) as unknown as Client;
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  cast(['rpc', 'anvil_impersonateAccount', owner]);
  cast(['rpc', 'anvil_setBalance', owner, '0x56bc75e2d63100000']);
  const pins: RootPins = { features: {}, nameCores: {} };
  for (const id of ordered.waves.flat().filter(id => required.has(id))) {
    let resource = resources.find(item => item.id === id)!;
    let transactionHash: `0x${string}` | undefined;
    if (resource.kind === 'call') {
      requireValue(false, `unexpected call in pin prerequisites: ${id}`);
    } else if (resource.kind === 'contract') {
      if (!resource.createdBy && cast(['code', resource.address]) === '0x') {
        const tx = transactionFor(resource);
        const receipt = record(
          parseJson(cast(['send', tx.to, tx.data, '--private-key', anvilKey, '--json']), 'local deployment receipt'),
          'local deployment receipt',
        );
        transactionHash = stringField(
          receipt.transactionHash,
          'local deployment transaction',
          bytes32,
        ) as `0x${string}`;
      }
      if (pinnedIds.includes(resource.id)) {
        requireValue(resource.salt && resource.initcodeHash, `${id} has no CREATE2 identity`);
        const pin = readFeaturePin(
          rpc,
          { address: resource.address, salt: resource.salt, initcodeHash: resource.initcodeHash },
          resource.createdCode ?? [],
        );
        const instance = pinnedModules.find(item => Object.values(item.resources.contract ?? {}).includes(resource.id))!;
        const key = (instance.path[1] as { key: string }).key;
        const name = Object.entries(instance.resources.contract!).find(([, id]) => id === resource.id)![0];
        (pins[pinGroup(instance)!][key] ??= {})[name] = pin;
        resource = {
          ...resource,
          expectedCodeHash: pin.codeHash as `0x${string}`,
          createdCode: pin.created.map(item => ({
            ...item,
            address: item.address as `0x${string}`,
            codeHash: item.codeHash as `0x${string}`,
          })),
        };
      }
    }
    const verified = await verifyResource(
      resource,
      client,
      resource.kind === 'contract' && resource.creationProofMode === 'pinned-runtime'
        ? { simulate: false }
        : { transactionHash },
    );
    requireValue(verified.status === 'verified', `${id} failed local pin verification: ${JSON.stringify(verified)}`);
  }
  for (const instance of pinnedModules) pins[pinGroup(instance)!][(instance.path[1] as { key: string }).key] ??= {};
  return pins;
}

// publish_root_l2 SELECTION_JSON OUTPUT_DIR: the Broadcaster of the channel, the one L2 contract that the root needs
// before it plans. It writes broadcaster.json. Oxide publishes the L2 token of each bridge.
export async function publishRootL2(args: string[]): Promise<void> {
  const [selectionFile, directory, ...extra] = args;
  requireValue(selectionFile && directory && extra.length === 0, 'usage: publish_root_l2 SELECTION_JSON OUTPUT_DIR');
  const out = requireIgnoredOutput(directory, 'root binding directory');
  mkdirSync(out, { recursive: true });
  const { selection } = rootSelection(parseJson(readFileSync(selectionFile), 'root selection'));
  const channel = selection.channel;
  if (channel != null) {
    writeJson(path.join(out, 'broadcaster.json'), await publishL2Broadcaster(stringField(channel, 'channel ID')));
  }
  console.log(JSON.stringify({ broadcasterFile: channel == null ? null : path.join(out, 'broadcaster.json') }));
}

// prepare_root_bindings SELECTION_JSON OUTPUT_DIR RELEASES_BUCKET. Reads Oxide's bridges file once and saves the copy
// that every later step of the run reads, then measures the feature and name-core pins on an L1 fork, or takes them
// from the completed root state when every pin target is retained.
export async function prepareRootBindings(args: string[]): Promise<void> {
  const [selectionFile, directory, bucket, ...extra] = args;
  requireValue(
    selectionFile && directory && bucket && extra.length === 0,
    'usage: prepare_root_bindings SELECTION_JSON OUTPUT_DIR RELEASES_BUCKET',
  );
  const sourceCommit = cleanCommit();
  const out = requireIgnoredOutput(directory, 'root binding directory');
  mkdirSync(out, { recursive: true });
  const temporary = mkdtempSync(path.join(out, '.bindings-'));
  try {
    const selection = parseJson(readFileSync(selectionFile), 'root selection');
    const { environment } = rootSelection(selection);
    const file = rootBridgesFile(environment);
    const copy = path.join(out, 'bridges-file.json');
    writeFileSync(copy, file.bytes, { mode: 0o600 });
    const bindings = {
      bridgesFile: { url: file.url, sha256: file.sha256, file: copy },
      features: {} as Record<string, FeaturePins>,
      nameCores: {} as Record<string, FeaturePins>,
      forwardingTables: {} as Record<string, string>,
      depositSubsidies: {} as Record<string, string>,
      fees: null as { thresholdSetter: string; feePool: string } | null,
    };
    const prepared = await rootInputs(selection, bindings, bucket);
    const vars = path.join(temporary, 'root.ethpvars');
    writeFileSync(vars, ethpvars(prepared.variables), { mode: 0o600 });
    const { spec, resources } = await rootResources(vars);
    const chain = { id: prepared.common.chainId, genesisHash: prepared.evidence.root.genesisHash as Hex };
    const state = await readRootState(prepared.evidence.environment, chain);
    const retained = retainedRootPins(spec, resources, state, chain);
    console.error(retained ? 'Root pins come from the completed root state' : 'Root pins are measured on a fork');
    const measured =
      retained ??
      (await withPinFork(l1Rpc(environment), rpc =>
        measureRootPins(spec, resources, String(prepared.variables.portalOwner), rpc),
      ));
    bindings.features = measured.features;
    bindings.nameCores = measured.nameCores;
    bindings.forwardingTables = moduleContractAddresses(spec, resources, 'forwardingTable', 'forwardingTable');
    bindings.depositSubsidies = moduleContractAddresses(spec, resources, 'nameRow', 'depositSubsidy');
    // The jar's releaser depends on the setter and the FeePool of the fees.
    bindings.fees = {
      thresholdSetter: moduleContractAddresses(spec, resources, 'fees', 'feeJarThresholdSetter').main!,
      feePool: moduleContractAddresses(spec, resources, 'fees', 'feePool').main!,
    };
    writeJson(path.join(out, 'bindings.json'), { ...bindings, sourceCommit });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ bindingsFile: path.join(out, 'bindings.json') }));
}

// prepare_root SELECTION_JSON OUTPUT_DIR RELEASES_BUCKET: prepare_root_bindings, then prepare_root_inputs with the
// bindings that it wrote. One process does both, so it makes one time each calculation that the two need.
export async function prepareRoot(args: string[]): Promise<void> {
  const [selectionFile, directory, bucket, ...extra] = args;
  requireValue(
    selectionFile && directory && bucket && extra.length === 0,
    'usage: prepare_root SELECTION_JSON OUTPUT_DIR RELEASES_BUCKET',
  );
  await prepareRootBindings([selectionFile, directory, bucket]);
  await prepareRootInputs([selectionFile, path.join(directory, 'bindings.json'), directory, bucket]);
}

export async function preparePlaygroundRoot(args: string[]): Promise<void> {
  const [directory, bucket, ...extra] = args;
  requireValue(directory && bucket && extra.length === 0, 'usage: prepare_playground_root OUTPUT_DIR RELEASES_BUCKET');
  const environment = stringField(process.env.TARGET_ENVIRONMENT, 'TARGET_ENVIRONMENT');
  playgroundPlanInputs(environment);
  const target = playgroundPeriphery(environment);
  requireValue(target, 'expected a resolved playground target');
  const out = requireIgnoredOutput(directory, 'root output directory');
  mkdirSync(out, { recursive: true });
  const selectionFile = path.join(out, 'selection.json');
  writeJson(selectionFile, playgroundSelection(target));
  await prepareRoot([selectionFile, out, bucket]);
}
