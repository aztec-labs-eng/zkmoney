import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { createLogger } from '@aztec-labs/foundation/log';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';
import { computeSharedSecretSalt, deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import { Secp256k1Point } from '@obsidion/resolver-lib/secp256k1_point.js';
import { generateResolutionProof } from '@obsidion/resolver-proof/index.js';
import { addressKey } from '@obsidion/watcher-lib/address-key';

import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import {
  type Address,
  type Hex,
  type PublicClient,
  bytesToHex,
  decodeFunctionData,
  encodeAbiParameters,
  getAbiItem,
  keccak256,
  parseAbi,
  parseAbiParameters,
} from 'viem';

import type { ProxyKind, ResolverConfig } from './config.js';
import { dayFromTimestamp } from './day.js';
import type { RateLimiter } from './rate_limiter.js';
import { readRegistration, undepositableReason } from './registry_reads.js';
import type { ResolverStore } from './resolver_store.js';
import type { ResolveOutcome, ResolverTelemetry } from './resolver_telemetry.js';
import { sendJson } from './send_json.js';

const ADDR_RESOLVER_ABI = parseAbi(['function addr(bytes32 node) view returns (address)']);
const RESOLVE_ABI = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes)']);

export type GatewayDeps = {
  config: ResolverConfig;
  depositSIPAFactory: Address;
  store: ResolverStore;
  publicClient: PublicClient;
  rateLimiter: RateLimiter;
  log: ReturnType<typeof createLogger>;
  resolve: (deps: GatewayDeps, nameHash: Hex) => Promise<Hex>;
  telemetry?: ResolverTelemetry;
  flushAfterEachRequest: boolean;
  prunedDay?: number;
};

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class UnexpectedSenderError extends GatewayError {
  constructor(sender: Hex, expected: string) {
    super(400, `unexpected sender ${sender}`);
    this.expected = expected;
  }

  readonly expected: string;
}

export class UndepositablePortalError extends GatewayError {
  constructor(reason: string) {
    super(409, `name cannot receive deposits: ${reason}`);
  }
}

export class UnknownNameError extends GatewayError {
  constructor(reason: string) {
    super(404, reason);
  }
}

export class ResolveStageError extends Error {
  constructor(
    readonly stage: 'proof' | 'store',
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export function classifyResolveError(err: unknown): ResolveOutcome {
  if (err instanceof GatewayError) {
    if (err instanceof UnexpectedSenderError) {
      return 'unexpected_sender';
    }
    if (err instanceof UndepositablePortalError) {
      return 'undepositable_portal';
    }
    if (err.status === 429) {
      return 'rate_limited';
    }
    if (err.message === 'rate limiter unavailable') {
      return 'limiter_unavailable';
    }
    if (err instanceof UnknownNameError) {
      return 'unknown_name';
    }
    if (err.status < 500) {
      return 'invalid_request';
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith('nonce space exhausted') || message.includes('nonce out of range')) {
    return 'nonce_exhausted';
  }
  if (err instanceof ResolveStageError) {
    return err.stage === 'proof' ? 'proof_error' : 'store_error';
  }
  return 'internal_error';
}

const INFURA_TOKEN_RE = /\S*infura\S*/gi;

export function redactInfuraKeys(message: string): string {
  return message.replace(INFURA_TOKEN_RE, token => (token.includes('/') ? '<infura-url>' : token));
}

export function decodeNameHash(callData: Hex): Hex {
  try {
    const { args } = decodeFunctionData({ abi: RESOLVE_ABI, data: callData });
    return decodeFunctionData({ abi: ADDR_RESOLVER_ABI, data: args[1] }).args[0];
  } catch {
    throw new GatewayError(400, 'expected {data} to be resolve(bytes,bytes) calldata that wraps addr(bytes32)');
  }
}

export function pruneNoncesOncePerDay(deps: GatewayDeps, day: number): void {
  if (deps.prunedDay !== undefined && deps.prunedDay >= day) {
    return;
  }
  deps.prunedDay = day;
  void deps.store.pruneNonces(day).then(
    dropped => dropped > 0 && deps.log.info(`pruned ${dropped} nonce counters`),
    err => deps.log.warn(`failed to prune nonce counters: ${(err as Error).message}`),
  );
}

export async function computeResolveResponse(deps: GatewayDeps, nameHash: Hex): Promise<Hex> {
  const { config, store, publicClient, depositSIPAFactory } = deps;

  const [registration, block] = await Promise.all([
    readRegistration(publicClient, config.nameRegistryAddress.toString(), nameHash),
    publicClient.getBlock(),
  ]);
  if (typeof registration === 'string') {
    throw new UnknownNameError(registration);
  }
  const { userAddress, user } = registration;

  const undepositable = await undepositableReason(
    publicClient,
    depositSIPAFactory,
    user.rollupVersion,
    config.depositTokens.map(token => token.toString() as Address),
  );
  if (undepositable !== undefined) {
    throw new UndepositablePortalError(undepositable);
  }

  const day = dayFromTimestamp(block.timestamp);
  const nonce = await store.nextNonce(userAddress, day).catch(err => {
    throw new ResolveStageError('store', err);
  });
  pruneNoncesOncePerDay(deps, day);

  const userPublicKey = new Secp256k1Point(user.publicKey.x, user.publicKey.y);
  const userL2Address = AztecAddress.fromStringUnsafe(user.l2Address);
  const sharedSecretSalt = computeSharedSecretSalt(userPublicKey, config.resolverPrivateKey, day, nonce);
  const recipientCommitment = bytesToHex(
    (await computeRecipientCommitment(sharedSecretSalt, userL2Address)).toBuffer(),
  );
  const recoveryCommitment = deriveRecoveryCommitment(sharedSecretSalt, EthAddress.fromString(userAddress));

  const intentHash = keccak256(encodeDepositIntentData(recipientCommitment));
  const proofStart = performance.now();
  const proofPromise = generateResolutionProof(
    {
      day,
      nonce,
      userPublicKey,
      resolverPublicKey: config.resolverPublicKey,
      userL2Address,
      resolverPrivateKey: config.resolverPrivateKey,
    },
    {
      threads: config.proverThreads,
      noirExecuteBinaryPath: config.noirExecuteBinaryPath,
    },
  ).then(
    result => {
      deps.telemetry?.proofGenerated((performance.now() - proofStart) / 1000);
      return result;
    },
    err => {
      throw new ResolveStageError('proof', err);
    },
  );
  const [{ proof, publicInputs }, sipa] = await Promise.all([
    proofPromise,
    predictSIPA(publicClient, depositSIPAFactory, {
      intentHash,
      recoveryCommitment: recoveryCommitment.toString(),
      resweepable: true,
    }),
  ]);

  deps.log.info(`resolved sipa ${sipa} (day ${day}, nonce ${nonce})`);
  return encodeAbiParameters(parseAbiParameters('bytes,bytes32[],address'), [bytesToHex(proof), publicInputs, sipa]);
}

function clientIp(req: IncomingMessage, proxyKind: ProxyKind): string {
  if (proxyKind === 'cloudfront') {
    const raw = req.headers['cloudfront-viewer-address'];
    const header = Array.isArray(raw) ? raw[raw.length - 1] : raw;
    if (typeof header === 'string' && header.length > 0) {
      return header.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    }
    return req.socket.remoteAddress ?? 'unknown';
  }
  if (proxyKind === 'apigw') {
    const forwarded = req.headers['x-forwarded-for'];
    const header = Array.isArray(forwarded) ? forwarded[forwarded.length - 1] : forwarded;
    if (typeof header === 'string') {
      const entries = header
        .split(',')
        .map(e => e.trim())
        .filter(e => e.length > 0);
      if (entries.length > 0) {
        return entries[entries.length - 1];
      }
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export async function parseRequest(req: IncomingMessage): Promise<{ sender: Hex; data: Hex }> {
  if (req.method === 'GET') {
    const segments = (req.url ?? '').split('/').filter(s => s.length > 0);
    if (segments.length !== 2) {
      throw new GatewayError(400, 'expected /{sender}/{data}.json');
    }
    return {
      sender: segments[0] as Hex,
      data: segments[1].replace(/\.json$/, '') as Hex,
    };
  }
  if (req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    let body: { sender?: unknown; data?: unknown } | null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      body = null;
    }
    if (typeof body?.sender !== 'string' || typeof body.data !== 'string') {
      throw new GatewayError(400, 'expected JSON {sender, data}');
    }
    return { sender: body.sender as Hex, data: body.data as Hex };
  }
  throw new GatewayError(405, 'method not allowed');
}

async function checkRateLimit(deps: GatewayDeps, ip: string, nameHash: Hex): Promise<void> {
  let allowed: boolean;
  try {
    allowed = await deps.rateLimiter.allow(ip, nameHash);
  } catch (err) {
    deps.log.error(`rate limiter check failed: ${(err as Error).message}`);
    throw new GatewayError(503, 'rate limiter unavailable');
  }
  if (!allowed) {
    throw new GatewayError(429, 'rate limit exceeded');
  }
}

function checkSender(deps: GatewayDeps, sender: Hex): void {
  const expected = deps.config.resolverAddress.toString();
  if (addressKey(sender) !== addressKey(expected)) {
    throw new UnexpectedSenderError(sender, expected);
  }
}

async function handle(deps: GatewayDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'GET' && req.url === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }
  const startedAt = performance.now();
  let status: number;
  let body: unknown;
  let outcome: ResolveOutcome;
  try {
    const { sender, data } = await parseRequest(req);
    const nameHash = decodeNameHash(data);
    await checkRateLimit(deps, clientIp(req, deps.config.proxyKind), nameHash);
    checkSender(deps, sender);
    const response = await deps.resolve(deps, nameHash);
    status = 200;
    body = { data: response };
    outcome = 'success';
  } catch (err) {
    status = err instanceof GatewayError ? err.status : 500;
    outcome = classifyResolveError(err);
    if (status >= 500) {
      deps.log.error(`gateway error: ${(err as Error).message}`);
    } else if (err instanceof UnexpectedSenderError) {
      deps.log.error(`${err.message}; this gateway answers for ${err.expected}`);
    }
    body = { message: redactInfuraKeys((err as Error).message) };
  }
  deps.telemetry?.resolveCompleted(outcome, (performance.now() - startedAt) / 1000);
  if (deps.flushAfterEachRequest) {
    await deps.telemetry?.flushBounded();
  }
  sendJson(res, status, body);
}

export type RunningGateway = {
  server: Server;
  port: number;
  close: () => Promise<void>;
};

export async function startGateway(
  config: ResolverConfig,
  store: ResolverStore,
  rateLimiter: RateLimiter,
  publicClient: PublicClient,
  depositSIPAFactory: Address,
  overrides: Partial<Pick<GatewayDeps, 'resolve' | 'telemetry' | 'flushAfterEachRequest' | 'log'>> = {},
): Promise<RunningGateway> {
  getAbiItem({ abi: RESOLVE_ABI, name: 'resolve' });
  const deps: GatewayDeps = {
    config,
    depositSIPAFactory,
    store,
    publicClient,
    rateLimiter,
    log: createLogger('oxide:resolver:gateway'),
    resolve: computeResolveResponse,
    flushAfterEachRequest: config.mode === 'gateway',
    ...overrides,
  };

  const server = createServer((req, res) => {
    void handle(deps, req, res).catch(err => {
      deps.log.error(`gateway error: ${(err as Error).message}`);
      try {
        sendJson(res, 500, {
          message: redactInfuraKeys((err as Error).message),
        });
      } catch {
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.httpPort, config.httpHost, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.httpPort;
  deps.log.info(`gateway listening on http://${config.httpHost}:${port}`);

  return {
    server,
    port,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}
