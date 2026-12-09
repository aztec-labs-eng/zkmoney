import { requireValue } from '../lib/commands.js';
import { publishCatalogJson, sha256 } from '../lib/s3_catalog_store.js';
import { deploymentProof } from '../lib/unit_result.js';
import type { PlaygroundContext, playgroundPublicationOrigins } from '../resolver/playground_runtime.js';
import type { AppEntry } from './compose_deployment.js';
import {
  publicEnvironmentPrefix,
  publicReleasePrefix,
  publicRevisionBytes,
  writePublicRevision,
} from './publish_deployment_manifest.js';

type Origins = ReturnType<typeof playgroundPublicationOrigins>;
type Document = Record<string, unknown>;

export async function playgroundReleaseTimestamp(
  executorDeployment: unknown,
  getBlock: (number: bigint) => Promise<{ hash: string | null; timestamp: bigint }>,
): Promise<string> {
  const proof = deploymentProof(executorDeployment, 'channel executor deployment');
  const block = await getBlock(BigInt(proof.blockNumber));
  requireValue(
    block.hash?.toLowerCase() === proof.blockHash.toLowerCase(),
    'channel executor deployment block is no longer canonical',
  );
  return new Date(Number(block.timestamp) * 1_000).toISOString();
}

export async function publishPlaygroundCandidate(
  context: PlaygroundContext,
  origins: Origins,
  entry: AppEntry,
  operator: { directory: string; value: Document },
  composed: { directory: string; value: Document },
  evidence: Document,
  operations = { writePublicRevision, publishCatalogJson, fetch: globalThis.fetch },
) {
  const { scope, region } = context.destination;
  requireValue(
    entry.deploymentId === `dep-${scope}`,
    'candidate deployment ID does not match the playground',
  );
  const dai = entry.bridges.filter(bridge => bridge.key === 'dai');
  const portals = entry.bridges.map(bridge => bridge.portal.toLowerCase());
  requireValue(
    dai.length === 1 &&
      dai[0]!.portal.toLowerCase() === context.source.primaryPortal &&
      new Set(portals).size === portals.length,
    'candidate must include the selected DAI Portal exactly once',
  );
  requireValue(
    dai[0]!.fpcBeneficiary &&
      dai[0]!.fpcBeneficiarySalt &&
      entry.fees?.fpcBeneficiary === dai[0]!.fpcBeneficiary &&
      entry.bridges.every(
        bridge =>
          bridge.fpcBeneficiary === undefined ||
          (bridge.fpcBeneficiary === dai[0]!.fpcBeneficiary &&
            bridge.fpcBeneficiarySalt === dai[0]!.fpcBeneficiarySalt),
      ),
    'candidate bridges do not name one playground ClaimFPC',
  );
  const bytes = publicRevisionBytes(entry, '6');
  const digest = sha256(bytes);
  const appPrefix = publicReleasePrefix('6', scope, 'oxide-app');
  const channelPrefix = publicEnvironmentPrefix('6', scope);
  const publicObject = (bucket: string, origin: string, prefix: string) => {
    const key = operations.writePublicRevision(bucket, prefix, region, bytes);
    requireValue(key === `${prefix}/revisions/${digest}.json`, 'unexpected public revision key');
    return { bucket, key, url: `${origin}/${key}`, sha256: digest };
  };
  const app = publicObject(origins.appBucket, origins.appOrigin, appPrefix);
  const channel = publicObject(origins.channelBucket, origins.channelOrigin, channelPrefix);
  for (const revision of [app, channel]) {
    const response = await operations.fetch(revision.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    requireValue(
      response.ok && sha256(Buffer.from(await response.arrayBuffer())) === revision.sha256,
      `CDN readback differs for ${revision.url}`,
    );
  }
  const save = (suffix: string, value: Document) =>
    operations.publishCatalogJson(origins.catalogBucket, scope, suffix, value);
  const operatorRef = save(operator.directory, operator.value);
  const entryRef = save(composed.directory, composed.value);
  const evidenceRef = save('publication/evidence', evidence);
  const wallet = {
    scope,
    manifestUrl: app.url,
    sha256: digest,
    portal: context.source.primaryPortal,
    accountFactory: entry.accountFactory.toLowerCase(),
  };
  const candidate = {
    version: 1,
    scope,
    deploymentId: entry.deploymentId,
    catalogBucket: origins.catalogBucket,
    app,
    channel,
    entry: entryRef,
    operator: operatorRef,
    evidence: evidenceRef,
    wallet,
  };
  const candidateRef = save('publication/candidates', candidate);
  return { candidate, candidateRef };
}
