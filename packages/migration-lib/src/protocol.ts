import { z } from 'zod';

export const SUPPORTED_PROTOCOL_VERSIONS = [1, 2] as const;
export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const PROTOCOL_VERSION = 2;

export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export const RESPONSE_FD = 3;

export const MIGRATION_KINDS = ['inter-rollup', 'intra-rollup'] as const;
export type MigrationKind = (typeof MIGRATION_KINDS)[number];

export const RECOVERY_KINDS = ['frozen-notes', 'frozen-deposit', 'unprocessed-deposit', 'withdrawal'] as const;
export type RecoveryKind = (typeof RECOVERY_KINDS)[number];

export const l1Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'expected a 20-byte 0x-prefixed L1 address');
export const bytes32 = z.string().regex(/^0x[0-9a-f]{64}$/, 'expected 32 bytes as 0x-prefixed lowercase hex');
export const hexData = z
  .string()
  .max(MAX_MESSAGE_BYTES)
  .regex(/^0x([0-9a-f]{2})*$/, 'expected 0x-prefixed lowercase hex bytes');
export const uint = z.string().regex(/^(0|[1-9][0-9]{0,77})$/, 'expected an unsigned integer as a decimal string');
export const commit = z.string().regex(/^[0-9a-f]{40}$/, 'expected a full 40-character git commit hash');
export const label = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'expected a lowercase label');

export const READ_PATHS = ['live-node', 'snapshot'] as const;
export type ReadPath = (typeof READ_PATHS)[number];

const recoveryKind = z.enum(RECOVERY_KINDS);

const portalEntry = z.object({
  label,
  portal: l1Address,
  underlying: l1Address,
  l2Token: bytes32,
  plainWithdrawalExecutor: l1Address.optional(),
});

const point = z.strictObject({ x: bytes32, y: bytes32 });

const teePublicKeys = z.strictObject({ publicKey: point, encryptionPublicKey: point });

const portalSpec = z.strictObject({
  label,
  underlying: l1Address.optional(),
  teeSigners: z.array(teePublicKeys).min(1).max(4).optional(),
});

const operation = z.object({
  target: l1Address,
  payoutToken: l1Address,
  calldata: hexData,
});

export const PROTOCOL_V1 = {
  hello: {
    params: z.strictObject({}),
    result: z.object({
      protocol: z.literal(1),
      oxideCommit: commit,
      aztecVersion: z.string().min(1).max(64),
      migrationKinds: z.array(z.enum(MIGRATION_KINDS)).max(4),
      recoveryKinds: z.array(recoveryKind).max(16),
      maxNotesPerRefund: z.number().int().positive().max(1024),
      readPaths: z.array(z.enum(READ_PATHS)).min(1).max(4),
    }),
  },
  start: {
    params: z.strictObject({
      l1RpcUrl: z.url({ protocol: /^https?$/ }),
      l1ChainId: uint,
      portals: z.array(portalSpec).min(1).max(8),
    }),
    result: z.object({
      rollupVersion: uint,
      rollup: l1Address,
      registry: l1Address,
      portals: z.array(portalEntry).min(1).max(8),
      nodeUrl: z.url({ protocol: /^https?$/ }).optional(),
    }),
  },
  seed: {
    params: z.strictObject({
      scenarios: z
        .array(
          z.discriminatedUnion('recovery', [
            z.strictObject({
              id: label,
              portal: label,
              recovery: z.literal('frozen-notes'),
              amount: uint,
              notes: z.number().int().min(1).max(64),
              owner: bytes32.optional(),
            }),
            z.strictObject({
              id: label,
              portal: label,
              recovery: z.enum(['frozen-deposit', 'unprocessed-deposit']),
              amount: uint,
              owner: bytes32.optional(),
            }),
            z.strictObject({
              id: label,
              portal: label,
              recovery: z.literal('withdrawal'),
              amount: uint,
              recipient: l1Address,
              relayerTip: uint,
            }),
          ]),
        )
        .min(1)
        .max(32),
    }),
    result: z.object({
      scenarios: z
        .array(
          z.object({
            id: label,
            owner: bytes32,
            sender: bytes32.optional(),
          }),
        )
        .max(32),
    }),
  },
  freeze: {
    params: z.strictObject({ portal: label }),
    result: z.object({
      frozenBy: l1Address,
      txHash: bytes32,
      checkpointNumber: uint,
      archiveRoot: bytes32,
    }),
  },
  capture: {
    params: z.strictObject({ readFrom: z.enum(READ_PATHS) }),
    result: z.object({
      frozenChain: z.object({
        archiveRoot: bytes32,
        checkpointNumber: uint,
        url: z.url({ protocol: /^https?$/ }).optional(),
      }),
      discovered: z.array(z.object({ id: label, noteCount: z.number().int().nonnegative(), amount: uint })),
    }),
  },
  detectWithdrawals: {
    params: z.strictObject({}),
    result: z.object({
      withdrawals: z
        .array(
          z.object({
            portal: label,
            txHash: bytes32,
            amount: uint,
            recipient: l1Address,
            relayerTip: uint,
            settled: z.boolean(),
          }),
        )
        .max(1024),
    }),
  },
  buildRecovery: {
    params: z.strictObject({ id: label, recipient: l1Address, relayerTip: uint, tipRecipient: l1Address }),
    result: z.object({
      operations: z.array(operation).min(1).max(16),
      recovery: recoveryKind,
      amount: uint,
      recipient: l1Address,
      relayerTip: uint,
      tipRecipient: l1Address,
    }),
  },
  shutdown: {
    params: z.strictObject({}),
    result: z.object({}),
  },
} as const;

const executorCall = z.strictObject({
  executor: l1Address,
  userPayload: hexData.max(2 + 2 * 4096),
});

export const PROTOCOL_V2 = {
  ...PROTOCOL_V1,
  hello: {
    params: PROTOCOL_V1.hello.params,
    result: PROTOCOL_V1.hello.result.extend({ protocol: z.literal(2) }),
  },
  buildRecovery: {
    params: z
      .strictObject({
        id: label,
        recipient: l1Address.optional(),
        relayerTip: uint.optional(),
        tipRecipient: l1Address,
        executorCall: executorCall.optional(),
      })
      .refine(
        p =>
          p.executorCall === undefined
            ? p.recipient !== undefined && p.relayerTip !== undefined
            : p.recipient === undefined && p.relayerTip === undefined,
        'expected either recipient and relayerTip, or executorCall',
      ),
    result: z.object({
      operations: z.array(operation).min(1).max(16),
      recovery: recoveryKind,
      amount: uint,
      executor: l1Address,
      userPayload: hexData,
      tipRecipient: l1Address,
      recipient: l1Address.optional(),
      relayerTip: uint.optional(),
    }),
  },
} as const;

export type ProtocolV1 = typeof PROTOCOL_V1;
export type ProtocolV2 = typeof PROTOCOL_V2;
export type MethodName = keyof ProtocolV2;
export type Params<M extends MethodName> = z.infer<ProtocolV2[M]['params']>;
export type Result<M extends MethodName> = z.infer<ProtocolV1[M]['result']> | z.infer<ProtocolV2[M]['result']>;

export const PROTOCOLS: Record<ProtocolVersion, ProtocolV1 | ProtocolV2> = { 1: PROTOCOL_V1, 2: PROTOCOL_V2 };

export const METHOD_NAMES = Object.keys(PROTOCOL_V2) as MethodName[];

const requestEnvelope = z.strictObject({
  protocol: z.number().int(),
  id: z.number().int().nonnegative(),
  method: z.string().max(64),
  params: z.unknown(),
});

const responseEnvelope = z.discriminatedUnion('ok', [
  z.strictObject({
    protocol: z.number().int(),
    id: z.number().int().nonnegative(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.strictObject({
    protocol: z.number().int(),
    id: z.number().int().nonnegative(),
    ok: z.literal(false),
    error: z.strictObject({ message: z.string().max(64 * 1024) }),
  }),
]);

export interface Request<M extends MethodName = MethodName> {
  protocol: ProtocolVersion;
  id: number;
  method: M;
  params: Params<M>;
}

export type Response =
  | { protocol: number; id: number; ok: true; result: unknown }
  | { protocol: number; id: number; ok: false; error: { message: string } };

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(PROTOCOL_V2, name);
}

export function isSupportedVersion(protocol: number): protocol is ProtocolVersion {
  return (SUPPORTED_PROTOCOL_VERSIONS as readonly number[]).includes(protocol);
}

function parseJsonLine(line: string, what: string): unknown {
  if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) {
    throw new ProtocolError(`${what} is longer than ${MAX_MESSAGE_BYTES} bytes`);
  }
  try {
    return JSON.parse(line);
  } catch {
    throw new ProtocolError(`${what} is not JSON: ${line.slice(0, 200)}`);
  }
}

function describeIssues(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
}

function checkVersion(protocol: number, what: string): ProtocolVersion {
  if (!isSupportedVersion(protocol)) {
    throw new ProtocolError(
      `${what} uses protocol ${protocol}, but this side speaks protocol ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`,
    );
  }
  return protocol;
}

function schemaOf<M extends MethodName>(protocol: ProtocolVersion, method: M) {
  return PROTOCOLS[protocol][method] as { params: z.ZodType; result: z.ZodType };
}

export function parseRequest(line: string): Request {
  const envelope = requestEnvelope.safeParse(parseJsonLine(line, 'The request'));
  if (!envelope.success) {
    throw new ProtocolError(`The request envelope is malformed: ${describeIssues(envelope.error)}`);
  }
  const { id, method, params } = envelope.data;
  const protocol = checkVersion(envelope.data.protocol, `Request ${id}`);
  if (!isMethodName(method)) {
    throw new ProtocolError(`Request ${id} names the unknown method "${method}"`);
  }
  const parsed = schemaOf(protocol, method).params.safeParse(params);
  if (!parsed.success) {
    throw new ProtocolError(`The params of ${method} request ${id} are malformed: ${describeIssues(parsed.error)}`);
  }
  return { protocol, id, method, params: parsed.data } as Request;
}

export function parseResponse(line: string): Response {
  const envelope = responseEnvelope.safeParse(parseJsonLine(line, 'The response'));
  if (!envelope.success) {
    throw new ProtocolError(`The response envelope is malformed: ${describeIssues(envelope.error)}`);
  }
  checkVersion(envelope.data.protocol, `Response ${envelope.data.id}`);
  return envelope.data;
}

export function parseResult<M extends MethodName>(protocol: ProtocolVersion, method: M, result: unknown): Result<M> {
  const parsed = schemaOf(protocol, method).result.safeParse(result);
  if (!parsed.success) {
    throw new ProtocolError(`The result of ${method} is malformed: ${describeIssues(parsed.error)}`);
  }
  return parsed.data as Result<M>;
}

export function parseParams<M extends MethodName>(protocol: ProtocolVersion, method: M, params: unknown): Params<M> {
  const parsed = schemaOf(protocol, method).params.safeParse(params);
  if (!parsed.success) {
    throw new ProtocolError(`The params of ${method} are malformed: ${describeIssues(parsed.error)}`);
  }
  return parsed.data as Params<M>;
}

export function encodeRequest<M extends MethodName>(
  protocol: ProtocolVersion,
  id: number,
  method: M,
  params: Params<M>,
): string {
  return JSON.stringify({ protocol, id, method, params });
}

export function encodeResult(protocol: ProtocolVersion, id: number, result: unknown): string {
  return JSON.stringify({ protocol, id, ok: true, result });
}

export function encodeError(protocol: ProtocolVersion, id: number, message: string): string {
  return JSON.stringify({ protocol, id, ok: false, error: { message: message.slice(0, 64 * 1024) } });
}
