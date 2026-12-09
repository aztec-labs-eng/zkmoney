import { address, bytes32, hex64, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { rollupVersionPattern } from '../lib/environment.js';
import { playgroundScope } from '../lib/periphery_context.js';
import { sha256, type CatalogRef } from '../lib/s3_catalog_store.js';
import {
  parseReleases,
  pinnedRelease,
  sameServedRelease,
  selectReleases,
  validateRelayerEntry,
  type Release,
} from './selection.js';

export const playgroundManifestOrigin = 'https://cdn.plyg.zk.money';
export const playgroundAssignmentsKey = 'playgrounds/relayers/assignments.json';
const publicRoot = 'manifest/v6';
export const sharedFeedKey = (rollup: string) => `${publicRoot}/playgrounds/rollups/${rollup}/releases.json`;
const jsonBytes = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

export type Assignment = { mode: 'shared' | 'dedicated'; rollup: string; candidateRef: CatalogRef };
export type Assignments = {
  assignments: Record<string, Assignment>;
  anchors: Record<string, string>;
};
type Channel = {
  entry: Record<string, unknown>;
  assignments: Release[];
  url: string;
  primary: string;
  wallet: Record<string, unknown>;
};

export function scopedCandidateRef(scope: string, value: unknown): CatalogRef {
  requireValue(playgroundScope.test(scope), 'invalid playground scope');
  const ref = record(value, 'candidate ref');
  const sha256 = stringField(ref.sha256, 'candidate SHA-256', hex64);
  const path = `playgrounds/${scope}/publication/candidates/${sha256}.json`;
  requireValue(ref.path === path, 'candidate reference has the wrong playground namespace or digest');
  return { path, sha256 };
}

export function parseAssignment(scope: string, value: unknown): Assignment {
  const assignment = record(value, 'playground assignment');
  requireValue(
    assignment.mode === 'shared' || assignment.mode === 'dedicated',
    'expected shared or dedicated assignment',
  );
  const rollup = stringField(assignment.rollup, 'assigned rollup version', rollupVersionPattern);
  return { mode: assignment.mode, rollup, candidateRef: scopedCandidateRef(scope, assignment.candidateRef) };
}

export async function loadPlaygroundChannel(
  scope: string,
  assignment: Assignment,
  bucket: string,
  readCandidate: (ref: CatalogRef) => Buffer,
  fetchChannel = globalThis.fetch,
): Promise<Channel> {
  const ref = scopedCandidateRef(scope, assignment.candidateRef);
  const privateBytes = readCandidate(ref);
  requireValue(sha256(privateBytes) === ref.sha256, 'private candidate digest differs');
  const candidate = record(parseJson(privateBytes, 'candidate'), 'candidate');
  const deploymentId = `dep-${scope}`;
  requireValue(
    candidate.version === 1 &&
      candidate.scope === scope &&
      candidate.deploymentId === deploymentId &&
      candidate.catalogBucket === bucket,
    'candidate does not describe this playground',
  );
  const channel = record(candidate.channel, 'candidate channel');
  const digest = stringField(channel.sha256, 'channel SHA-256', hex64);
  const key = `${publicRoot}/${scope}/revisions/${digest}.json`;
  const url = `${playgroundManifestOrigin}/${key}`;
  requireValue(
    channel.bucket === bucket && channel.key === key && channel.url === url,
    'candidate channel is outside the shared playground origin or namespace',
  );
  const response = await fetchChannel(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  requireValue(response.ok, `candidate channel returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  requireValue(sha256(bytes) === digest, 'channel release digest differs from the candidate');
  const doc = record(parseJson(bytes, 'channel release'), 'channel release');
  requireValue(doc.schemaVersion === '5' && Array.isArray(doc.deployments), 'candidate must use schema version 5');
  const entries = doc.deployments.map(value => record(value, 'channel deployment'));
  const exact = entries.filter(entry => entry.deploymentId === deploymentId && entry.deploymentType === 'oxide-app');
  requireValue(exact.length === 1 && entries.length === 1, `channel must contain only app ${deploymentId}`);
  const assignments = parseReleases(doc);
  for (const release of assignments) {
    requireValue(
      release.chainId === '11155111' &&
        release.rollupVersion === assignment.rollup &&
        release.withdrawalProtocol === 'l1-operation',
      `Portal ${release.portal} is not compatible with Sepolia rollup ${assignment.rollup}. Use Dedicated on a compatible rollup or a different bridge.`,
    );
    validateRelayerEntry(release);
  }
  const wallet = record(candidate.wallet, 'candidate wallet');
  const primary = stringField(wallet.portal, 'candidate primary Portal', address).toLowerCase();
  requireValue(
    assignments.some(entry => entry.key === 'dai' && entry.portal === primary),
    'candidate wallet does not name the channel DAI Portal',
  );
  return { entry: exact[0]!, assignments, url, primary, wallet };
}

export type Worker = {
  id: string;
  modes: 'l1-operations' | 'l1-operations,fpc-funding';
  rollup: string;
  manifestUrl: string;
  anchor: string;
  releases: Release[];
};
type Feed = { bytes: Buffer; worker?: Worker };
const emptyFeed: Feed = { bytes: jsonBytes({ schemaVersion: '5', deployments: [] }) };

type StateIdentity = ReturnType<typeof stateIdentity>;

function stateIdentity(value: unknown) {
  const fields = record(value, 'relayer SQLite identity');
  return {
    chainId: stringField(fields.chainId, 'SQLite chain ID', /^[1-9]\d*$/),
    rollupVersion: stringField(fields.rollupVersion, 'SQLite rollup version', rollupVersionPattern),
    portal: stringField(fields.portal, 'SQLite Portal', address).toLowerCase(),
    l2Token: stringField(fields.l2Token, 'SQLite L2 token', bytes32).toLowerCase(),
    broadcaster: stringField(fields.broadcaster, 'SQLite Broadcaster', bytes32).toLowerCase(),
  };
}

export function retainedStateAction(expected: StateIdentity, saved: unknown): 'initialize' | 'reuse' | 'archive' {
  if (saved === null) return 'initialize';
  return JSON.stringify(stateIdentity(saved)) === JSON.stringify(stateIdentity(expected)) ? 'reuse' : 'archive';
}

export function reserveSharedPortals(portals: Map<string, string>, scope: string, candidates: string[]) {
  for (const portal of candidates) {
    const existing = portals.get(portal);
    requireValue(
      !existing || existing === scope,
      `Portal ${portal} is already assigned to another channel (${existing}, ${scope}). Use Dedicated or a different bridge.`,
    );
    portals.set(portal, scope);
  }
}

function sharedFeed(rollup: string, state: Assignments, channels: Map<string, Channel>): Feed {
  const deployments = [];
  const portals = new Map<string, string>();
  for (const scope of Object.keys(state.assignments).sort()) {
    const assignment = state.assignments[scope]!;
    if (assignment.mode !== 'shared' || assignment.rollup !== rollup) continue;
    const channel = channels.get(scope)!;
    reserveSharedPortals(
      portals,
      scope,
      channel.assignments.map(release => release.portal),
    );
    deployments.push({ ...channel.entry, label: `dep-${scope}` });
  }
  const doc = { schemaVersion: '5', deployments };
  const entries = parseReleases(doc);
  const previous = state.anchors[rollup];
  const anchor = previous && portals.has(previous) ? previous : [...portals.keys()].sort()[0];
  const bytes = jsonBytes(doc);
  if (!anchor) return { bytes };
  const { selected } = selectReleases(entries, pinnedRelease(entries, anchor), {});
  requireValue(selected.length === portals.size, 'shared relayer selection would drop a Portal');
  return {
    bytes,
    worker: {
      id: `shared-${rollup}`,
      modes: 'l1-operations',
      rollup,
      manifestUrl: `${playgroundManifestOrigin}/${sharedFeedKey(rollup)}`,
      anchor,
      releases: selected,
    },
  };
}

function dedicated(
  scope: string,
  assignment: Assignment | undefined,
  channel: Channel | undefined,
): Worker | undefined {
  if (assignment?.mode !== 'dedicated' || !channel) return undefined;
  return {
    id: `dedicated-${scope.slice('plyg-'.length)}`,
    modes: 'l1-operations,fpc-funding',
    rollup: assignment.rollup,
    manifestUrl: channel.url,
    anchor: channel.primary,
    releases: channel.assignments,
  };
}

export async function planPlaygroundAssignment(
  current: Assignments,
  scope: string,
  requested: Assignment | undefined,
  load: (scope: string, assignment: Assignment) => Promise<Channel>,
) {
  requireValue(playgroundScope.test(scope), 'invalid playground scope');
  const previous = current.assignments[scope];
  if (!previous && !requested) {
    return {
      next: current,
      oldFeed: emptyFeed.bytes,
      newFeed: emptyFeed.bytes,
      plan: {
        scope,
        rollup: null,
        before: [],
        after: [],
        stop: [],
        start: [],
        stateChecks: [],
        affectsShared: false,
        noOp: true,
      },
    };
  }
  const rollup = requested?.rollup ?? previous?.rollup;
  requireValue(
    rollup && (!previous || previous.rollup === rollup),
    'detach and verify the old assignment before moving to another rollup',
  );
  const affectsShared = previous?.mode === 'shared' || requested?.mode === 'shared';
  const next = { assignments: { ...current.assignments }, anchors: { ...current.anchors } };
  if (requested) next.assignments[scope] = requested;
  else delete next.assignments[scope];
  const oldChannels = new Map<string, Channel>();
  for (const [name, assignment] of Object.entries(current.assignments)) {
    if (assignment.rollup === rollup && ((affectsShared && assignment.mode === 'shared') || name === scope)) {
      oldChannels.set(name, await load(name, assignment));
    }
  }
  const newChannels = new Map(oldChannels);
  if (requested) newChannels.set(scope, await load(scope, requested));
  else newChannels.delete(scope);
  const oldFeed = affectsShared ? sharedFeed(rollup, current, oldChannels) : emptyFeed;
  const newFeed = affectsShared ? sharedFeed(rollup, next, newChannels) : emptyFeed;
  if (affectsShared) {
    if (newFeed.worker) next.anchors[rollup] = newFeed.worker.anchor;
    else delete next.anchors[rollup];
  }
  const oldDedicated = dedicated(scope, previous, oldChannels.get(scope));
  const newDedicated = dedicated(scope, requested, newChannels.get(scope));
  const before = [oldFeed.worker, oldDedicated].filter(worker => worker !== undefined);
  const after = [newFeed.worker, newDedicated].filter(worker => worker !== undefined);
  const switching = previous && requested && previous.mode !== requested.mode;
  const stop = before
    .filter(worker => {
      const replacement = after.find(item => item.id === worker.id);
      return (
        !replacement ||
        replacement.anchor !== worker.anchor ||
        replacement.manifestUrl !== worker.manifestUrl ||
        (switching && worker.id === (previous.mode === 'shared' ? oldFeed.worker?.id : oldDedicated?.id)) ||
        worker.releases.some(
          entry =>
            !replacement.releases.some(
              other => entry.portal === other.portal && entry.label === other.label && sameServedRelease(entry, other),
            ),
        )
      );
    })
    .map(worker => worker.id);
  const start = after
    .filter(worker => stop.includes(worker.id) || !before.some(item => item.id === worker.id))
    .map(worker => worker.id);
  const stateChecks = after.flatMap(worker =>
    worker.releases.map(release => ({
      slot: worker.id,
      identity: stateIdentity({ ...release, broadcaster: release.l2Broadcaster }),
    })),
  );
  return {
    next,
    oldFeed: oldFeed.bytes,
    newFeed: newFeed.bytes,
    plan: {
      scope,
      rollup,
      before,
      after,
      stop,
      start,
      stateChecks,
      affectsShared,
      noOp: false,
      ...(affectsShared ? { feedSha256: sha256(newFeed.bytes) } : {}),
    },
  };
}

export type AssignmentPlan = Awaited<ReturnType<typeof planPlaygroundAssignment>>['plan'];

export function parseAssignments(value: unknown): Assignments {
  const state = record(value, 'relayer catalog');
  requireValue(state.version === 1, 'unsupported relayer catalog');
  requireValue(!state.inFlight, 'a relayer reconcile is in flight or needs protected recovery');
  const assignments = Object.fromEntries(
    Object.entries(record(state.assignments, 'relayer assignments')).map(([scope, assignment]) => [
      scope,
      parseAssignment(scope, assignment),
    ]),
  );
  const anchors = Object.fromEntries(
    Object.entries(record(state.anchors, 'shared relayer anchors')).map(([rollup, anchor]) => [
      stringField(rollup, 'rollup version', rollupVersionPattern),
      stringField(anchor, 'anchor Portal', address).toLowerCase(),
    ]),
  );
  return { assignments, anchors };
}
