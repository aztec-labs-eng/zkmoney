import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { OPERATOR_PRIVATE_KEY_BYTES } from '@obsidion/l1-contracts/resolver_shared_secret.js';

import { hexToBytes, isHex } from 'viem';

import { MEMORY_RATE_LIMITER_URL } from './memory_rate_limiter.js';

/**
 * Where the gateway runs: `local` = one process on local state (dev/e2e) that also runs the handover indexer on a
 * timer, `gateway` = one instance of the Lambda fleet on the shared SQL store and the shared rate limiter.
 */
export type ResolverMode = 'local' | 'gateway';

/** What the process runs: a gateway, or `indexer` = the scheduled Lambda that indexes handovers into the SQL store. */
export type ServiceMode = ResolverMode | 'indexer';

/**
 * Which ingress fronts this listener, and therefore where the true client IP has to come from for rate-limiter
 * bucketing:
 *   - `none`      → socket peer address; every forwarded-for header is ignored as client-controlled
 *   - `apigw`     → API Gateway is the sole hop; last `X-Forwarded-For` entry is what API Gateway appended
 *   - `cloudfront`→ CloudFront + API Gateway; read `CloudFront-Viewer-Address`, which CloudFront sets itself and
 *                   strips any client-supplied version of, so it is unforgeable. XFF is now a two-hop chain and its
 *                   last entry is API Gateway's view of the CloudFront edge IP — useless as a client identifier.
 */
export type ProxyKind = 'none' | 'apigw' | 'cloudfront';

export type ResolverConfig = {
  mode: ResolverMode;
  /** The operator's MLKEM1024-P384 private key (32 bytes), whose public key its entry publishes. */
  operatorPrivateKey: Uint8Array;
  /** The address the AccountMetadataRegistry keys this operator's entry by, which records and handovers name. */
  operatorAddress: EthAddress;
  /** NameRegistry — the root every record read goes through. */
  nameRegistryAddress: EthAddress;
  /** The Resolver module this gateway answers for, and the only `sender` an EIP-3668 callback may name. Configured
   *  rather than read off `NameRegistry.resolver`, because a deployment env that preserves its registry across
   *  generations keeps that pointer on the module an earlier Pool needs. The service predicts SIPAs on its
   *  `DEPOSIT_SIPA_FACTORY`. */
  resolverAddress: EthAddress;
  l1RpcUrl: string;
  /** ERC20s a SIPA may be funded with. The gateway refuses a name when no portal of these tokens is open. */
  depositTokens: EthAddress[];
  httpHost: string;
  httpPort: number;
  /**
   * Which ingress fronts this listener. Wrong either way breaks rate limiting — trusting a hop that is not there lets
   * clients forge their bucket; not trusting one that is buckets everyone under the proxy's address.
   */
  proxyKind: ProxyKind;
  /** Local state dir for the LMDB store. Used only when there is no dbUrl. */
  dataDir?: string;
  /** Per-(client IP, resolved name) cap: at most this many resolves an hour for one IP+name pair. */
  requestsPerHour: number;
  /** Shared SQL store URL. Required in gateway mode. Absent in local mode → LMDB at dataDir. */
  dbUrl?: string;
  dbSchema?: string;
  /** CA bundle for TLS to the SQL store (the baked RDS bundle in prod). */
  dbCaPath?: string;
  /** Shared rate-limiter store URL. Local mode may use the in-process limiter. */
  redisUrl: string;
  /** Explicit proving thread count; absent → the bb default (min(16, cores)). */
  proverThreads?: number;
  /** Native `noir-execute` binary solving the circuit witness; absent → the wasm solver bundled with noir_js. */
  noirExecuteBinaryPath?: string;
  /** The resolver operator this process runs for. Absent in dev and e2e runs. */
  operatorId?: string;
};

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`missing required env var: ${name}`);
  }
  return value;
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value === '' ? undefined : value;
}

function requirePrivateKey(name: string): Uint8Array {
  const key = requireEnv(name);
  if (!isHex(key) || hexToBytes(key).length !== OPERATOR_PRIVATE_KEY_BYTES) {
    throw new Error(`${name} must be a ${OPERATOR_PRIVATE_KEY_BYTES}-byte hex key`);
  }
  return hexToBytes(key);
}

export function loadMode(): ServiceMode {
  const mode = optionalEnv('OXIDE_RESOLVER_MODE') ?? 'local';
  if (mode !== 'local' && mode !== 'gateway' && mode !== 'indexer') {
    throw new Error(`OXIDE_RESOLVER_MODE must be local, gateway or indexer (got '${mode}')`);
  }
  return mode;
}

function loadProxyKind(mode: ResolverMode): ProxyKind {
  // In production, the gateway Lambda sits behind CloudFront in front of API Gateway; the deploy sets this env var
  // explicitly. If it is unset (dev image, or a bare API-GW-only deploy), fall back to `apigw` in gateway mode and
  // `none` in local mode — that matches the pre-CloudFront default without a client-controlled bucket.
  const raw = optionalEnv('OXIDE_RESOLVER_PROXY_KIND');
  if (raw === undefined) {
    return mode === 'gateway' ? 'apigw' : 'none';
  }
  if (raw !== 'none' && raw !== 'apigw' && raw !== 'cloudfront') {
    throw new Error(`OXIDE_RESOLVER_PROXY_KIND must be none, apigw or cloudfront (got '${raw}')`);
  }
  return raw;
}

/** Where the handovers to this operator are: the settings the gateway and the indexer share. */
function loadHandoverSource(): Pick<ResolverConfig, 'operatorAddress' | 'nameRegistryAddress' | 'l1RpcUrl'> {
  return {
    operatorAddress: EthAddress.fromString(requireEnv('OXIDE_RESOLVER_OPERATOR_ADDRESS')),
    nameRegistryAddress: EthAddress.fromString(requireEnv('OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS')),
    l1RpcUrl: requireEnv('OXIDE_RESOLVER_L1_RPC_URL'),
  };
}

/** The settings of the handover indexer, which writes the index of the gateway fleet's SQL store. */
export type IndexerConfig = Pick<
  ResolverConfig,
  | 'operatorAddress'
  | 'nameRegistryAddress'
  | 'l1RpcUrl'
  | 'httpHost'
  | 'httpPort'
  | 'dbSchema'
  | 'dbCaPath'
  | 'operatorId'
> & { mode: 'indexer'; dbUrl: string };

export function loadIndexerConfig(): IndexerConfig {
  return {
    mode: 'indexer',
    ...loadHandoverSource(),
    httpHost: optionalEnv('OXIDE_RESOLVER_HTTP_HOST') ?? '127.0.0.1',
    httpPort: parseInt(optionalEnv('OXIDE_RESOLVER_HTTP_PORT') ?? '8081', 10),
    dbUrl: requireEnv('OXIDE_RESOLVER_DB_URL'),
    dbSchema: optionalEnv('OXIDE_RESOLVER_DB_SCHEMA'),
    dbCaPath: optionalEnv('OXIDE_RESOLVER_DB_CA_PATH'),
    operatorId: optionalEnv('OXIDE_RESOLVER_OPERATOR_ID'),
  };
}

export function loadConfig(): ResolverConfig {
  const mode = loadMode();
  if (mode === 'indexer') {
    throw new Error('OXIDE_RESOLVER_MODE=indexer runs no gateway: load its settings with loadIndexerConfig');
  }
  const source = loadHandoverSource();

  // Required: with no token, every name is undepositable.
  const depositTokens = requireEnv('OXIDE_RESOLVER_DEPOSIT_TOKENS')
    .split(',')
    .map(t => t.trim())
    .filter(t => t.length > 0)
    .map(t => EthAddress.fromString(t));
  if (depositTokens.length === 0) {
    throw new Error('OXIDE_RESOLVER_DEPOSIT_TOKENS must list at least one token');
  }

  const dbUrl = optionalEnv('OXIDE_RESOLVER_DB_URL');
  if (mode === 'gateway' && !dbUrl) {
    throw new Error('OXIDE_RESOLVER_DB_URL is required in gateway mode — the fleet shares one SQL store');
  }
  const dataDir = optionalEnv('OXIDE_RESOLVER_DATA_DIR');
  if (!dbUrl && !dataDir) {
    throw new Error('no OXIDE_RESOLVER_DB_URL and no OXIDE_RESOLVER_DATA_DIR — nowhere to put the store');
  }

  const redisUrl = optionalEnv('OXIDE_RESOLVER_REDIS_URL');
  if (!redisUrl) {
    // The gateway is deployed as a fleet, so a per-instance bucket would multiply the limit by the instance count and
    // reset on every cold start. Only local mode, which runs as one process, can use the in-process limiter.
    throw new Error(`${mode} mode requires OXIDE_RESOLVER_REDIS_URL — the rate limit is fleet-wide or it is nothing`);
  }
  if (mode === 'gateway' && redisUrl === MEMORY_RATE_LIMITER_URL) {
    throw new Error(`gateway mode requires a shared OXIDE_RESOLVER_REDIS_URL, not ${MEMORY_RATE_LIMITER_URL}`);
  }

  const proverThreads = optionalEnv('OXIDE_RESOLVER_PROVER_THREADS');
  const requestsPerHour = optionalEnv('OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR') ?? '100';
  if (!/^[1-9][0-9]*$/.test(requestsPerHour)) {
    throw new Error('OXIDE_RESOLVER_RATE_REQUESTS_PER_HOUR must be a positive whole number');
  }

  return {
    mode,
    operatorPrivateKey: requirePrivateKey('OXIDE_RESOLVER_PRIVATE_KEY'),
    ...source,
    resolverAddress: EthAddress.fromString(requireEnv('OXIDE_RESOLVER_ADDRESS')),
    depositTokens,
    httpHost: optionalEnv('OXIDE_RESOLVER_HTTP_HOST') ?? '127.0.0.1',
    httpPort: parseInt(optionalEnv('OXIDE_RESOLVER_HTTP_PORT') ?? '8081', 10),
    // Gateway instances always sit behind an ingress. A local run defaults to a direct connection, so it reads the
    // socket address rather than a header the client controls.
    proxyKind: loadProxyKind(mode),
    dataDir,
    requestsPerHour: parseInt(requestsPerHour, 10),
    dbUrl,
    dbSchema: optionalEnv('OXIDE_RESOLVER_DB_SCHEMA'),
    dbCaPath: optionalEnv('OXIDE_RESOLVER_DB_CA_PATH'),
    redisUrl,
    proverThreads: proverThreads ? parseInt(proverThreads, 10) : undefined,
    noirExecuteBinaryPath: optionalEnv('OXIDE_RESOLVER_NOIR_EXECUTE_BINARY_PATH'),
    operatorId: optionalEnv('OXIDE_RESOLVER_OPERATOR_ID'),
  };
}
