import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { secp256k1 } from '@obsidion/resolver-lib/libsecp256k1.js';
import { Secp256k1Point } from '@obsidion/resolver-lib/secp256k1_point.js';

import { type Hex, hexToBytes, isHex } from 'viem';

import { MEMORY_RATE_LIMITER_URL } from './memory_rate_limiter.js';

export type ResolverMode = 'local' | 'gateway';

export type ProxyKind = 'none' | 'apigw' | 'cloudfront';

export type ResolverConfig = {
  mode: ResolverMode;
  resolverPrivateKey: Uint8Array;
  resolverPublicKey: Secp256k1Point;
  nameRegistryAddress: EthAddress;
  resolverAddress: EthAddress;
  l1RpcUrl: string;
  depositTokens: EthAddress[];
  httpHost: string;
  httpPort: number;
  proxyKind: ProxyKind;
  dataDir?: string;
  requestsPerHour: number;
  dbUrl?: string;
  dbSchema?: string;
  dbCaPath?: string;
  redisUrl: string;
  proverThreads?: number;
  noirExecuteBinaryPath?: string;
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

function requireHex32(name: string): Hex {
  const value = requireEnv(name);
  if (!isHex(value) || hexToBytes(value).length !== 32) {
    throw new Error(`${name} must be a 32-byte hex string`);
  }
  return value;
}

function loadMode(): ResolverMode {
  const mode = optionalEnv('OXIDE_RESOLVER_MODE') ?? 'local';
  if (mode !== 'local' && mode !== 'gateway') {
    throw new Error(`OXIDE_RESOLVER_MODE must be local or gateway (got '${mode}')`);
  }
  return mode;
}

function loadProxyKind(mode: ResolverMode): ProxyKind {
  const raw = optionalEnv('OXIDE_RESOLVER_PROXY_KIND');
  if (raw === undefined) {
    return mode === 'gateway' ? 'apigw' : 'none';
  }
  if (raw !== 'none' && raw !== 'apigw' && raw !== 'cloudfront') {
    throw new Error(`OXIDE_RESOLVER_PROXY_KIND must be none, apigw or cloudfront (got '${raw}')`);
  }
  return raw;
}

export function loadConfig(): ResolverConfig {
  const mode = loadMode();

  const resolverPrivateKey = hexToBytes(requireHex32('OXIDE_RESOLVER_PRIVATE_KEY'));
  if (!secp256k1.privateKeyVerify(resolverPrivateKey)) {
    throw new Error('OXIDE_RESOLVER_PRIVATE_KEY is not a valid secp256k1 scalar');
  }
  const resolverPublicKey = Secp256k1Point.fromSec1(secp256k1.publicKeyCreate(resolverPrivateKey, false));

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
    resolverPrivateKey,
    resolverPublicKey,
    nameRegistryAddress: EthAddress.fromString(requireEnv('OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS')),
    resolverAddress: EthAddress.fromString(requireEnv('OXIDE_RESOLVER_ADDRESS')),
    l1RpcUrl: requireEnv('OXIDE_RESOLVER_L1_RPC_URL'),
    depositTokens,
    httpHost: optionalEnv('OXIDE_RESOLVER_HTTP_HOST') ?? '127.0.0.1',
    httpPort: parseInt(optionalEnv('OXIDE_RESOLVER_HTTP_PORT') ?? '8081', 10),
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
