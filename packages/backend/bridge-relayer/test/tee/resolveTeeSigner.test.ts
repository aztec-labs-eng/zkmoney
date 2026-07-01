/**
 * Tests for `resolveTeeSigner` — the env-gated branch in
 * `createRelayerBackend.ts` that picks `LocalTEESignerClient.fromEnv`
 * vs `RemoteTEESignerClient.connect` based on `TEE_BACKEND`.
 *
 * Tests target the helper directly with an injected `env` map, so the
 * full relayer bootstrap doesn't need to run. We mock both signer
 * factories at the module boundary.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../src/tee/LocalTEESignerClient.js", () => ({
  LocalTEESignerClient: {
    fromEnv: vi.fn(),
  },
}))

vi.mock("../../src/tee/RemoteTEESignerClient.js", () => ({
  RemoteTEESignerClient: {
    connect: vi.fn(),
  },
}))

import { LocalTEESignerClient } from "../../src/tee/LocalTEESignerClient.js"
import { RemoteTEESignerClient } from "../../src/tee/RemoteTEESignerClient.js"
import { resolveTeeSigner } from "../../src/createRelayerBackend.js"
import type { BridgeContext } from "@oxide/oxide-lib/types.js"
import { sepolia } from "viem/chains"

const FAKE_PORTAL = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3" as const

function makeBridgeContext(overrides: Partial<BridgeContext> = {}): BridgeContext {
  return {
    l1Portal: { toString: () => FAKE_PORTAL } as any,
    l1ChainId: 11155111n,
    l2Portal: {
      toString: () => "0x0179ec8d15e0c2714a598fe64207275a9233dfff43e6e6da6c6ad4f6e2b23c83",
    } as any,
    rollupVersion: 1n,
    ...overrides,
  }
}

const fakeLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  fatal: vi.fn(),
  trace: vi.fn(),
  verbose: vi.fn(),
  silent: vi.fn(),
  module: "test",
  level: "info" as const,
  isLevelEnabled: () => true,
  createChild: () => fakeLogger,
} as any

function baseArgs(extra: Partial<Parameters<typeof resolveTeeSigner>[0]> = {}) {
  return {
    bridgeContext: makeBridgeContext(),
    l1RpcUrl: "http://l1.rpc",
    l1Chain: sepolia,
    portalAddress: FAKE_PORTAL,
    l2BridgeIsPlaceholder: false,
    logger: fakeLogger,
    ...extra,
  }
}

describe("resolveTeeSigner", () => {
  beforeEach(() => {
    vi.mocked(LocalTEESignerClient.fromEnv).mockReset()
    vi.mocked(RemoteTEESignerClient.connect).mockReset()
    vi.mocked(fakeLogger.info).mockReset()
  })

  it("uses pre-set config.teeSigner directly and skips both factories (test-override short-circuit)", async () => {
    const preset = { __tag: "preset-signer" } as any
    const result = await resolveTeeSigner(
      baseArgs({ configTeeSigner: preset, env: {} }),
    )
    expect(result).toBe(preset)
    expect(LocalTEESignerClient.fromEnv).not.toHaveBeenCalled()
    expect(RemoteTEESignerClient.connect).not.toHaveBeenCalled()
  })

  it("defaults to local when TEE_BACKEND is unset", async () => {
    const signer = { __tag: "local-signer" } as any
    vi.mocked(LocalTEESignerClient.fromEnv).mockResolvedValueOnce(signer)

    const ctx = makeBridgeContext()
    const result = await resolveTeeSigner(
      baseArgs({
        bridgeContext: ctx,
        env: { TEE_SECP_SK: "0x02" },
      }),
    )

    expect(result).toBe(signer)
    expect(LocalTEESignerClient.fromEnv).toHaveBeenCalledTimes(1)
    expect(LocalTEESignerClient.fromEnv).toHaveBeenCalledWith(ctx, expect.any(Object))
  })

  it("uses local path for TEE_BACKEND=local explicitly", async () => {
    const signer = { __tag: "local-signer" } as any
    vi.mocked(LocalTEESignerClient.fromEnv).mockResolvedValueOnce(signer)

    const result = await resolveTeeSigner(
      baseArgs({ env: { TEE_BACKEND: "local", TEE_SECP_SK: "0x02" } }),
    )

    expect(result).toBe(signer)
    expect(LocalTEESignerClient.fromEnv).toHaveBeenCalledTimes(1)
    expect(RemoteTEESignerClient.connect).not.toHaveBeenCalled()
  })

  it("uses remote path for TEE_BACKEND=remote with a tuple enclaveUrl + local keys unset + L2 bridge resolved", async () => {
    const signer = { __tag: "remote-signer", ethAddress: { toString: () => "0xenclave" } } as any
    vi.mocked(RemoteTEESignerClient.connect).mockResolvedValueOnce(signer)

    const ctx = makeBridgeContext()
    const result = await resolveTeeSigner(
      baseArgs({
        bridgeContext: ctx,
        enclaveUrl: "http://enclave/rpc",
        env: { TEE_BACKEND: "remote" },
      }),
    )

    expect(result).toBe(signer)
    expect(RemoteTEESignerClient.connect).toHaveBeenCalledTimes(1)
    expect(RemoteTEESignerClient.connect).toHaveBeenCalledWith(
      "http://enclave/rpc",
      ctx,
      expect.any(Object), // viem client
      FAKE_PORTAL,
    )
    expect(LocalTEESignerClient.fromEnv).not.toHaveBeenCalled()
  })

  it("throws when TEE_BACKEND=remote AND no manifest tuple supplied an enclave URL", async () => {
    await expect(
      resolveTeeSigner(baseArgs({ env: { TEE_BACKEND: "remote" } })),
    ).rejects.toThrow(/oxide manifest tuple/)
  })

  it("ignores a legacy TEE_ENCLAVE_HTTP_URL env var (no longer read)", async () => {
    await expect(
      resolveTeeSigner(
        baseArgs({
          env: { TEE_BACKEND: "remote", TEE_ENCLAVE_HTTP_URL: "http://stale/rpc" },
        }),
      ),
    ).rejects.toThrow(/oxide manifest tuple/)
    expect(RemoteTEESignerClient.connect).not.toHaveBeenCalled()
  })

  it("throws when TEE_BACKEND=remote AND the L2 bridge address is unresolved (placeholder)", async () => {
    await expect(
      resolveTeeSigner(
        baseArgs({
          l2BridgeIsPlaceholder: true,
          enclaveUrl: "http://e/rpc",
          env: { TEE_BACKEND: "remote" },
        }),
      ),
    ).rejects.toThrow(/L2 bridge address to be resolved/)
  })

  it("warns (does not throw) when TEE_BACKEND=remote AND the obsolete TEE_GRUMPKIN_SK is still set", async () => {
    const signer = { __tag: "remote-signer", ethAddress: { toString: () => "0xenclave" } } as any
    vi.mocked(RemoteTEESignerClient.connect).mockResolvedValueOnce(signer)
    vi.mocked(fakeLogger.warn).mockReset()

    const result = await resolveTeeSigner(
      baseArgs({
        enclaveUrl: "http://e/rpc",
        env: {
          TEE_BACKEND: "remote",
          TEE_GRUMPKIN_SK: "0x01",
        },
      }),
    )

    expect(result).toBe(signer)
    expect(fakeLogger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/TEE_GRUMPKIN_SK.*no longer used/),
    )
  })

  it("throws when TEE_BACKEND=remote AND TEE_SECP_SK is set (mixed signals)", async () => {
    await expect(
      resolveTeeSigner(
        baseArgs({
          enclaveUrl: "http://e/rpc",
          env: {
            TEE_BACKEND: "remote",
            TEE_SECP_SK: "0x02",
          },
        }),
      ),
    ).rejects.toThrow(/Mixed signals/)
  })

  it("throws when TEE_BACKEND is an invalid value", async () => {
    await expect(
      resolveTeeSigner(baseArgs({ env: { TEE_BACKEND: "invalid" } })),
    ).rejects.toThrow(/must be "local" or "remote"/)
  })

  it("falls through to local error when TEE_BACKEND=local and TEE_SECP_SK is unset (sandbox regression guard)", async () => {
    vi.mocked(LocalTEESignerClient.fromEnv).mockRejectedValueOnce(
      new Error("TEE_SECP_SK missing — set 32-byte hex or use LocalTEESignerClient.ephemeral for tests"),
    )

    await expect(
      resolveTeeSigner(baseArgs({ env: { TEE_BACKEND: "local" } })),
    ).rejects.toThrow(/TEE_SECP_SK missing/)
  })
})
