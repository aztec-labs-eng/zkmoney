import { Buffer32 } from "@aztec/foundation/buffer"
import { EthAddress } from "@aztec/stdlib/block"
import {
  decodeResponse,
  encodeRequest,
  type RpcParams,
  type RpcResult,
} from "@oxide/oxide-lib/codec.js"
import type {
  ExitFinalizationInput,
  ExitFinalizationOutput,
  FrozenMessageEscapeDoorFinalizationInput,
  FrozenMessageEscapeDoorFinalizationOutput,
  FrozenNotesEscapeDoorFinalizationInput,
  FrozenNotesEscapeDoorFinalizationOutput,
  SecpPublicKey,
  SignTokenOperationOutput,
  TeeSigner,
  TokenOperation,
} from "@oxide/oxide-lib/types.js"

type SandboxSignerRpcMethod =
  | "signTokenOperation"
  | "signExitFinalization"
  | "signFrozenNotesEscapeDoorFinalization"
  | "signFrozenMessageEscapeDoorFinalization"

export interface LoadSandboxTeeSignerOptions {
  /** Extra headers sent to the local relayer, e.g. a dev-tier edge shared secret. */
  headers?: Record<string, string>
  /** Bounds metadata and signing requests. Defaults to the mobile remote-signer timeout. */
  timeoutMs?: number
}

interface SandboxTeeSignerStatus {
  publicKey: {
    x: string
    y: string
  }
  ethAddress: string
  encryptionPublicKey: string
}

const DEFAULT_TIMEOUT_MS = 20_000

/**
 * Sandbox-only TeeSigner proxy. It talks to the bridge-relayer's local dev
 * signer endpoint, which intentionally exposes plaintext oxide RPC envelopes
 * because the in-process sandbox signer has no enclave HPKE keypair.
 */
export class SandboxTeeSigner implements TeeSigner {
  private constructor(
    private readonly relayerUrl: string,
    public readonly publicKey: SecpPublicKey,
    public readonly ethAddress: EthAddress,
    public readonly encryptionPublicKey: Buffer32,
    private readonly options: Required<LoadSandboxTeeSignerOptions>,
  ) {}

  static async connect(
    relayerUrl: string,
    options: LoadSandboxTeeSignerOptions = {},
  ): Promise<SandboxTeeSigner> {
    const normalizedRelayerUrl = normalizeBaseUrl(relayerUrl)
    const resolvedOptions = {
      headers: options.headers ?? {},
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }
    const status = await fetchJson<SandboxTeeSignerStatus>(
      joinUrl(normalizedRelayerUrl, "/tee-signer/status"),
      {
        method: "GET",
        headers: resolvedOptions.headers,
      },
      resolvedOptions.timeoutMs,
    )

    return new SandboxTeeSigner(
      normalizedRelayerUrl,
      {
        x: Buffer32.fromString(readHex(status.publicKey?.x, "publicKey.x", 32)),
        y: Buffer32.fromString(readHex(status.publicKey?.y, "publicKey.y", 32)),
      },
      EthAddress.fromString(readHex(status.ethAddress, "ethAddress", 20)),
      Buffer32.fromString(readHex(status.encryptionPublicKey, "encryptionPublicKey", 32)),
      resolvedOptions,
    )
  }

  signTokenOperation(operation: TokenOperation): Promise<SignTokenOperationOutput> {
    return this.call("signTokenOperation", operation)
  }

  signExitFinalization(input: ExitFinalizationInput): Promise<ExitFinalizationOutput> {
    return this.call("signExitFinalization", input)
  }

  signFrozenNotesEscapeDoorFinalization(
    input: FrozenNotesEscapeDoorFinalizationInput,
  ): Promise<FrozenNotesEscapeDoorFinalizationOutput> {
    return this.call("signFrozenNotesEscapeDoorFinalization", input)
  }

  signFrozenMessageEscapeDoorFinalization(
    input: FrozenMessageEscapeDoorFinalizationInput,
  ): Promise<FrozenMessageEscapeDoorFinalizationOutput> {
    return this.call("signFrozenMessageEscapeDoorFinalization", input)
  }

  private async call<M extends SandboxSignerRpcMethod>(
    method: M,
    params: RpcParams<M>,
  ): Promise<RpcResult<M>> {
    const response = await fetchText(
      joinUrl(this.relayerUrl, "/tee-signer/rpc"),
      {
        method: "POST",
        headers: {
          ...this.options.headers,
          "content-type": "application/json",
        },
        body: encodeRequest(method, params),
      },
      this.options.timeoutMs,
    )
    return await decodeResponse(method, response)
  }
}

export async function loadSandboxTeeSigner(
  relayerUrl: string,
  options?: LoadSandboxTeeSignerOptions,
): Promise<TeeSigner> {
  return await SandboxTeeSigner.connect(relayerUrl, options)
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) {
    throw new Error("Sandbox TEE signer relayer URL is required")
  }
  return trimmed.replace(/\/+$/, "")
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`
}

function readHex(value: unknown, label: string, bytes: number): `0x${string}` {
  if (typeof value !== "string") {
    throw new Error(`Sandbox TEE signer status missing ${label}`)
  }
  const re = new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`)
  if (!re.test(value)) {
    throw new Error(`Sandbox TEE signer status has invalid ${label}`)
  }
  return value as `0x${string}`
}

async function fetchText(url: string, init: RequestInit, timeoutMs: number): Promise<string> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: ac.signal })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`Sandbox TEE signer returned HTTP ${response.status}: ${text}`)
    }
    return text
  } catch (err) {
    if ((err as { name?: string }).name === "AbortError") {
      throw new Error(`Sandbox TEE signer timed out after ${timeoutMs}ms`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJson<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const text = await fetchText(url, init, timeoutMs)
  return JSON.parse(text) as T
}
