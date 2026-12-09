import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Address, type PublicClient, encodeFunctionData, parseAbi } from 'viem';
import { labelhash, namehash, normalize } from 'viem/ens';

import { type AppEntry, type EntryPlan, entryUnit, isApp, publishEntry } from '../composer/compose_deployment.js';
import { publicEnvironmentPrefix, readPublic, writePublic } from '../composer/publish_deployment_manifest.js';
import { checkAccount, manifestBucket, resolve } from '../lib/aws_param_helpers.js';
import { record, requireValue, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { parseUnitId } from '../lib/unit_id.js';
import { readCurrent, s3Store } from '../lib/unit_record.js';
import { type Json, operatorAddress, operatorContext, parseArguments, report, sameAddress } from './common.js';

const ensV1 = parseAbi([
  'function owner(bytes32) view returns (address)',
  'function resolver(bytes32) view returns (address)',
  'function setResolver(bytes32,address)',
]);
const ensV2 = parseAbi([
  'function getTokenId(uint256) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function getResolver(string) view returns (address)',
  'function setResolver(uint256,address)',
]);
const namesAbi = parseAbi(['function resolver() view returns (address)']);

export async function ensState(client: PublicClient, registry: Address, version: number, domain: string) {
  requireValue(version === 1 || version === 2, 'registryVersion must be 1 or 2');
  requireValue(domain === normalize(domain) && domain.includes('.'), 'domain must be a normalized full ENS name');
  if (version === 1) {
    const node = namehash(domain);
    const owner = await client.readContract({ address: registry, abi: ensV1, functionName: 'owner', args: [node] });
    const resolver = await client.readContract({
      address: registry,
      abi: ensV1,
      functionName: 'resolver',
      args: [node],
    });
    return {
      owner,
      resolver,
      data: (target: Address) => encodeFunctionData({ abi: ensV1, functionName: 'setResolver', args: [node, target] }),
    };
  }
  const label = domain.split('.')[0]!;
  const tokenId = await client.readContract({
    address: registry,
    abi: ensV2,
    functionName: 'getTokenId',
    args: [BigInt(labelhash(label))],
  });
  const owner = await client.readContract({ address: registry, abi: ensV2, functionName: 'ownerOf', args: [tokenId] });
  const resolver = await client.readContract({
    address: registry,
    abi: ensV2,
    functionName: 'getResolver',
    args: [label],
  });
  return {
    owner,
    resolver,
    tokenId: tokenId.toString(),
    data: (target: Address) => encodeFunctionData({ abi: ensV2, functionName: 'setResolver', args: [tokenId, target] }),
  };
}

function deploymentFacts(entry: Json): Json {
  const {
    ensDomain: _domain,
    ensNode: _node,
    updatedAt: _updated,
    label: _label,
    warnings: _warnings,
    revisions: _revisions,
    ...facts
  } = entry;
  return facts;
}

// Each public object keeps its shape, label, history and other deployments. Only the two ENS fields change.
export function ensPublicDocuments(
  entry: AppEntry,
  domain: string,
  expectedLabel: string,
  documents: unknown[],
): Json[] {
  requireValue(documents.length === 3, 'read all three public manifest objects');
  const metadata = { ensDomain: domain, ensNode: namehash(domain) };
  return documents.map((value, index) => {
    const next = structuredClone(record(value, 'public manifest'));
    let selected: Json;
    if (index === 1) {
      requireValue(next.deploymentId === entry.deploymentId, 'another deployment is selected in apps/current.json');
      selected = next;
    } else {
      requireValue(
        next.schemaVersion === '5' && Array.isArray(next.deployments),
        'public release list must use schema 5',
      );
      const matches = next.deployments.filter(
        item => record(item, 'public deployment').deploymentId === entry.deploymentId,
      );
      requireValue(matches.length === 1, 'public release list must contain the deployment exactly once');
      selected = record(matches[0], 'public deployment');
    }
    requireValue(
      selected.label === (index === 2 ? entry.deploymentId : expectedLabel),
      'public release label differs from the reviewed label',
    );
    requireValue(
      isDeepStrictEqual(deploymentFacts(selected), deploymentFacts(entry as unknown as Json)),
      'public deployment differs from the catalog; publish that revision before ENS cutover',
    );
    Object.assign(selected, metadata);
    return next;
  });
}

type EntryCurrent = NonNullable<EntryPlan['current']> & { entry: AppEntry };

// One deployment's ENS metadata and where it is published: its catalog entry and the three public manifest objects.
// `bind` sees every read of the entry, so an operator journal can pin it.
function ensPublication(
  input: Json,
  environment: ReturnType<typeof deployEnvironment>,
  directory: string,
  bind: (current: EntryCurrent) => void,
) {
  checkAccount(environment.name);
  const records =
    process.env.RELEASE_BUCKET ??
    stringField(
      resolve(environment.name, undefined, ['RELEASE_BUCKET']).get('RELEASE_BUCKET')?.value,
      'RELEASE_BUCKET',
    );
  const bucket = manifestBucket(environment.name);
  const id = parseUnitId('entry', input.deploymentId);
  const major = stringField(input.majorVersion, 'majorVersion', /^[1-9][0-9]*$/);
  const expectedLabel = stringField(
    input.expectedLabel,
    'expectedLabel',
    new RegExp(`^v${major}\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$`),
  );
  const domain = stringField(input.domain, 'ENS domain');
  requireValue(domain === normalize(domain) && domain.includes('.'), 'domain must be a normalized full ENS name');
  const metadata = { ensDomain: domain, ensNode: namehash(domain) };
  const store = s3Store(records, environment.name);
  const currentEntry = (): EntryCurrent => {
    const current = readCurrent(store, entryUnit, id);
    requireValue(current && isApp(current.record.entry), `${id} has no app deployment entry`);
    const entry = current.record.entry;
    requireValue(entry.chainId === String(environment.chain.chainId), 'deployment entry is on another L1');
    requireValue(!entry.ensDomain || entry.ensDomain === domain, 'deployment already names another ENS domain');
    requireValue(!entry.ensNode || entry.ensNode === metadata.ensNode, 'deployment already names another ENS node');
    const result = { ...current, entry };
    bind(result);
    return result;
  };
  const prefix = publicEnvironmentPrefix(major, environment.name);
  const keys = [`${prefix}/apps/releases.json`, `${prefix}/apps/current.json`, `${prefix}/releases.json`];
  const readPublicFiles = () =>
    keys.map((key, index) => {
      const item = readPublic(bucket, key, environment.region, path.join(directory, `public-${index}.json`));
      requireValue(item, `public manifest is missing: ${key}`);
      return item;
    });
  return {
    id,
    domain,
    expectedLabel,
    metadata,
    keys,
    currentEntry,
    // Checks that the public objects show the catalog's revision of the entry under the reviewed label.
    check(entry: AppEntry) {
      ensPublicDocuments(
        entry,
        domain,
        expectedLabel,
        readPublicFiles().map(item => item.value),
      );
    },
    // Writes the metadata into the public objects, then into the catalog entry, and reads each back.
    write(entry: AppEntry) {
      currentEntry();
      // Read fresh ETags right before writing. These public keys are mutable; catalog revisions are not.
      const files = readPublicFiles();
      const next = ensPublicDocuments(
        entry,
        domain,
        expectedLabel,
        files.map(item => item.value),
      );
      for (const [index, item] of files.entries()) {
        currentEntry();
        if (!isDeepStrictEqual(item.value, next[index])) {
          writePublic(
            bucket,
            keys[index]!,
            environment.region,
            next[index],
            item,
            path.join(directory, `public-next-${index}.json`),
          );
        }
        const readback = readPublic(
          bucket,
          keys[index]!,
          environment.region,
          path.join(directory, `public-check-${index}.json`),
        );
        requireValue(
          isDeepStrictEqual(readback?.value, next[index]),
          `public manifest readback differs: ${keys[index]}`,
        );
      }
      const current = currentEntry();
      if (current.entry.ensDomain !== domain || current.entry.ensNode !== metadata.ensNode) {
        const {
          kind: _kind,
          id: _id,
          environment: _environment,
          anchorSha256: _anchor,
          previous: _previous,
          ...candidate
        } = current.record;
        candidate.entry = { ...current.entry, ...metadata, updatedAt: new Date().toISOString() };
        publishEntry(store, { current, candidate, changed: true });
      }
      const amended = currentEntry();
      requireValue(
        amended.entry.ensDomain === domain && amended.entry.ensNode === metadata.ensNode,
        'catalog ENS metadata readback differs',
      );
    },
  };
}

export async function ensCutover(args: string[]): Promise<void> {
  const context = await operatorContext(args, 'ens_cutover');
  try {
    const { input, environment, client, signer, journal } = context;
    const registry = operatorAddress(input.registry, 'ENS registry');
    const version = input.registryVersion;
    requireValue(version === 1 || version === 2, 'registryVersion must be 1 or 2');
    const previous = operatorAddress(input.expectedResolver, 'expected ENS resolver');
    const publication = ensPublication(input, environment, context.directory, current =>
      journal.bind(
        'deployment',
        {
          anchor: current.record.anchorSha256,
          requires: current.record.requires,
          smoke: current.record.smoke ?? null,
          entry: deploymentFacts(current.entry as unknown as Json),
        },
        context.write,
      ),
    );
    const { domain } = publication;
    const before = publication.currentEntry();
    const target = operatorAddress(before.entry.sipaResolver, 'deployment Resolver');
    const code = await client.getCode({ address: target });
    requireValue(code && code !== '0x', 'target Resolver has no code');
    const liveResolver = await client.readContract({
      address: operatorAddress(before.entry.nameRegistry, 'NameRegistry'),
      abi: namesAbi,
      functionName: 'resolver',
    });
    requireValue(sameAddress(liveResolver, target), 'NameRegistry has not handed over to the target Resolver');
    publication.check(before.entry);
    const state = await ensState(client, registry, version, domain);
    requireValue(sameAddress(state.owner, signer), 'configured signer does not own the ENS name');
    requireValue(
      sameAddress(state.resolver, previous) || sameAddress(state.resolver, target),
      'ENS resolver differs from both expected and target',
    );
    const data = state.data(target);
    if (!sameAddress(state.resolver, target)) {
      await client.call({ account: signer, to: registry, data });
    }
    if (context.write) {
      if (!sameAddress(state.resolver, target)) {
        await context.send('ens', registry, data);
      }
      const after = await ensState(client, registry, version, domain);
      requireValue(
        sameAddress(after.owner, signer) && sameAddress(after.resolver, target),
        'ENS owner or resolver did not match after cutover',
      );
      publication.write(before.entry);
    }
    report(context.directory, {
      environment: environment.name,
      write: context.write,
      deploymentId: publication.id,
      registry,
      registryVersion: version,
      owner: state.owner,
      previousResolver: state.resolver,
      targetResolver: target,
      ...publication.metadata,
      publicKeys: publication.keys,
      label: publication.expectedLabel,
    });
  } finally {
    context.close();
  }
}

// ens_metadata CONFIG_JSON OUTPUT_DIRECTORY [--write]: names a deployment's ENS domain in its catalog entry and public
// manifests without touching ENS, for an environment that registers no ENS name, such as a testnet prototype. The
// wallet needs ensDomain to hash names; ENS lookups of those names stay unresolved. It runs ens_cutover's manifest
// checks and writes, and signs nothing.
export function ensMetadata(args: string[]): void {
  const options = parseArguments(args, 'ens_metadata');
  requireValue(!options.secret && !options.keystore, 'ens_metadata signs nothing; drop --key-secret and --keystore');
  mkdirSync(options.directory, { recursive: true });
  const environment = deployEnvironment();
  const publication = ensPublication(options.input, environment, options.directory, () => {});
  const before = publication.currentEntry();
  publication.check(before.entry);
  if (options.write) publication.write(before.entry);
  report(options.directory, {
    environment: environment.name,
    write: options.write,
    deploymentId: publication.id,
    ...publication.metadata,
    publicKeys: publication.keys,
    label: publication.expectedLabel,
  });
}
