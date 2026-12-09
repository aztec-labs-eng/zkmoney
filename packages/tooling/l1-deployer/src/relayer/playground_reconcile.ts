import { createAztecNodeClient } from '@aztec-labs/aztec.js/node';

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { readPublic } from '../composer/publish_deployment_manifest.js';
import { aws, playgroundFoundation } from '../lib/aws_param_helpers.js';
import { playgroundNodeTransport, type PlaygroundNodeBinding } from '../lib/aztec_node.js';
import { parseJson, record, repoRoot, requireValue, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { fetchCatalogBytes } from '../lib/s3_catalog_store.js';
import {
  loadPlaygroundChannel,
  parseAssignment,
  parseAssignments,
  planPlaygroundAssignment,
  playgroundAssignmentsKey,
  playgroundManifestOrigin,
  reserveSharedPortals,
  sharedFeedKey,
} from './playground_assignment.js';
import { checkRollupInputs } from './prepare_relayer.js';

async function playgroundRead<T>(
  read: (
    target: ReturnType<typeof deployEnvironment>,
    context: NonNullable<ReturnType<typeof playgroundPeriphery>>,
    bucket: string,
    file: string,
  ) => Promise<T>,
) {
  const target = deployEnvironment();
  const context = playgroundPeriphery(target.name);
  requireValue(context && target.chain.chainId === 11155111, 'a resolved Sepolia playground is required');
  const foundation = playgroundFoundation(target.name);
  const bucket = `obsidion-plyg-manifest-${target.accountId}`;
  requireValue(
    foundation.catalog_bucket === bucket &&
      foundation.manifest_bucket === bucket &&
      foundation.manifest_origin === playgroundManifestOrigin,
    'unexpected playground manifest bucket or origin',
  );
  const work = mkdtempSync(path.join(os.tmpdir(), 'playground-relayers-'));
  try {
    return await read(target, context, bucket, path.join(work, 'object.json'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function checkPlaygroundReservation(args: string[]) {
  requireValue(!args.length, 'usage: relayer_playground_check_reservation');
  await playgroundRead(async (target, context, bucket, file) => {
    const snapshot = readPublic(bucket, playgroundAssignmentsKey, target.region, file);
    if (!snapshot) return;
    const current = parseAssignments(snapshot.value);
    const rollup = context.source.rollupVersion;
    const scope = target.name;
    requireValue(
      !current.assignments[scope] || current.assignments[scope].rollup === rollup,
      'detach and verify the old assignment before moving to another rollup',
    );
    const owners = new Map<string, string>();
    for (const [name, assignment] of Object.entries(current.assignments)) {
      if (name === scope || assignment.mode !== 'shared' || assignment.rollup !== rollup) continue;
      const channel = await loadPlaygroundChannel(name, assignment, bucket, ref => fetchCatalogBytes(bucket, ref));
      reserveSharedPortals(
        owners,
        name,
        channel.assignments.map(release => release.portal),
      );
    }
    reserveSharedPortals(
      owners,
      scope,
      Object.values(context.source.bridges).map(bridge => bridge.portal),
    );
  });
}

async function readPlan(requestFile: string) {
  return await playgroundRead(async (target, context, bucket, file) => {
    const { name: scope, region } = target;
    const request = record(parseJson(readFileSync(requestFile), 'assignment request'), 'assignment request');
    requireValue(request.scope === scope, 'assignment request has the wrong playground scope');
    const requested =
      request.mode === 'remove'
        ? undefined
        : parseAssignment(scope, {
            mode: request.mode,
            candidateRef: request.candidateRef,
            rollup: context.source.rollupVersion,
          });
    const snapshot = readPublic(bucket, playgroundAssignmentsKey, region, file);
    const current = snapshot ? parseAssignments(snapshot.value) : { assignments: {}, anchors: {} };
    const { oldFeed, plan } = await planPlaygroundAssignment(current, scope, requested, async (name, assignment) => {
      const channel = await loadPlaygroundChannel(name, assignment, bucket, ref => fetchCatalogBytes(bucket, ref));
      if (name === scope && assignment.candidateRef.sha256 === requested?.candidateRef.sha256) {
        requireValue(
          channel.primary === context.source.primaryPortal &&
            Object.entries(context.source.bridges).every(([key, bridge]) =>
              channel.assignments.some(release => release.key === key && release.portal === bridge.portal),
            ),
          'candidate channel differs from the resolved bridge',
        );
      }
      return channel;
    });
    if (plan.affectsShared && plan.rollup !== null) {
      const feed = readPublic(bucket, sharedFeedKey(plan.rollup), region, file);
      requireValue(
        feed ? readFileSync(file).equals(oldFeed) : !plan.before.some(worker => worker.id === `shared-${plan.rollup}`),
        'shared feed is out of sync with the verified catalog; use protected recovery',
      );
    }
    return { target, plan };
  });
}

export async function reconcilePlaygroundRelayer(args: string[]) {
  const [requestFile, mode, ...extra] = args;
  requireValue(
    requestFile && mode === '--plan' && !extra.length,
    'usage: relayer_playground_reconcile REQUEST_JSON --plan; activation is not available',
  );
  console.log(JSON.stringify((await readPlan(requestFile)).plan, null, 2));
}

export { playgroundNodeTransport };

export async function checkPlaygroundRelayerInputs(args: string[]) {
  const [requestFile, workerId, ...extra] = args;
  requireValue(
    requestFile && workerId && !extra.length,
    'usage: relayer_playground_check_inputs REQUEST_JSON WORKER_ID',
  );
  const { target, plan } = await readPlan(requestFile);
  const worker = plan.after.find(item => item.id === workerId);
  requireValue(worker, 'slot is not a worker in the verified playground plan');
  const readSecret = (name: 'aztec-node' | 'l1-rpc-url') => {
    const result = aws<{ SecretString: string }>(target.name, [
      'secretsmanager',
      'get-secret-value',
      '--secret-id',
      `zkmoney-relayer-plyg-${worker.id}/${name}`,
      '--version-stage',
      'AWSCURRENT',
    ]);
    return stringField(result.SecretString, 'slot secret', /\S/).trim();
  };
  const asset = path.join(repoRoot, 'iac/modules/oxide-periphery/relayer/templates/playground-node.mjs');
  const { parsePlaygroundRelayerNode } = (await import(pathToFileURL(asset).href)) as {
    parsePlaygroundRelayerNode: (value: string, modes: string) => PlaygroundNodeBinding;
  };
  const binding = parsePlaygroundRelayerNode(readSecret('aztec-node'), worker.modes);
  const node = createAztecNodeClient(binding.url, { fetch: playgroundNodeTransport(binding) });
  await checkRollupInputs(target, worker.rollup, node, worker.releases, undefined, readSecret('l1-rpc-url'));
}
