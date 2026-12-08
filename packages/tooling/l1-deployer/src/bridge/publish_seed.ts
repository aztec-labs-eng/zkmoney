import { requireValue } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { type CatalogRef, catalogBytesRef, catalogPath, publishCatalogBytes } from '../lib/s3_catalog_store.js';
import {
  type BridgeSeedDocument,
  deploymentSeedBytes,
  deploymentSeedSha256,
  readSeedDocument,
} from './parse_bridge_seed.js';

// The deployment inputs of the checked-in bridge seed, which must be the seed that the root inputs were made from,
// and the catalog directory that holds them.
function bridgeSeedObject(
  bridgeId: string,
  bridgeFactory: string,
  expectedHash: string,
  generated?: BridgeSeedDocument,
) {
  const environment = deployEnvironment().name;
  const document = generated ?? readSeedDocument(environment, bridgeId, bridgeFactory);
  requireValue(deploymentSeedSha256(document) === expectedHash, 'deployment seed changed since bridge preparation');
  return {
    prefix: catalogPath(environment, `deployments/seeds/bridges/${bridgeId}`),
    bytes: deploymentSeedBytes(document),
  };
}

const seedName = (digest: string) => `${digest}.json`;

// The reference that publishBridgeSeed gives. This makes no request.
export function bridgeSeedRef(
  bridgeId: string,
  bridgeFactory: string,
  expectedHash: string,
  generated?: BridgeSeedDocument,
): CatalogRef {
  const { prefix, bytes } = bridgeSeedObject(bridgeId, bridgeFactory, expectedHash, generated);
  return catalogBytesRef(prefix, bytes, seedName);
}

export function publishBridgeSeed(
  bridgeId: string,
  bridgeFactory: string,
  bucket: string,
  expectedHash: string,
  generated?: BridgeSeedDocument,
): CatalogRef {
  const { prefix, bytes } = bridgeSeedObject(bridgeId, bridgeFactory, expectedHash, generated);
  return publishCatalogBytes(bucket, prefix, bytes, seedName);
}
