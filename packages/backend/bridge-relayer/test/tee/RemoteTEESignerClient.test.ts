/**
 * Unit tests for RemoteTEESignerClient. Mirrors the mobile-side
 * loadTeeSigner.test.ts mock pattern: mock both
 * `@oxide/oxide-client/remote_signer.js` (the upstream signer factory)
 * and `@oxide/l1-contracts/tee_portal.js` (the portal contract
 * constructor). Tests exercise the wrapper boundary — argument shape,
 * timeout plumbing, error propagation, delegation, and the
 * non-rebindable portalContext semantics.
 *
 * No DB / no PXE / no real fetch — all module-level deps mocked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@oxide/oxide-client/remote_signer.js", () => ({
  RemoteTeeSigner: {
    connect: vi.fn(),
  },
}))

vi.mock("@oxide/l1-contracts/tee_portal.js", () => ({
  TEEPortalContract: vi.fn(),
}))

import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { TEEPortalContract } from "@oxide/l1-contracts/tee_portal.js"
import type { PortalContext } from "@oxide/oxide-lib/types.js"

import { RemoteTEESignerClient } from "../../src/tee/RemoteTEESignerClient.js"

const FAKE_PORTAL_ADDRESS = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3" as const
const FAKE_VIEM_CLIENT = { chain: { id: 11155111 } } as any

function makePortalContext(overrides: Partial<PortalContext> = {}): PortalContext {
  return {
    l1Portal: { toString: () => FAKE_PORTAL_ADDRESS } as any,
    l1ChainId: 11155111n,
    l2Portal: { toString: () => "0x0179ec8d15e0c2714a598fe64207275a9233dfff43e6e6da6c6ad4f6e2b23c83" } as any,
    rollupVersion: 1n,
    ...overrides,
  }
}

type FakeInnerSigner = {
  publicKey: any
  ethAddress: any
  encryptionPublicKey: any
  signTokenOperation: ReturnType<typeof vi.fn>
  signWithdrawalFinalization: ReturnType<typeof vi.fn>
  signFrozenNotesRefundFinalization: ReturnType<typeof vi.fn>
  signFrozenDepositRefundFinalization: ReturnType<typeof vi.fn>
  signUnprocessedDepositRefundFinalization: ReturnType<typeof vi.fn>
}

function makeFakeInnerSigner(overrides: Partial<FakeInnerSigner> = {}): FakeInnerSigner {
  return {
    publicKey: { x: 0n, y: 0n },
    ethAddress: { toString: () => "0xenclave-eth" },
    encryptionPublicKey: {},
    signTokenOperation: vi.fn(async () => "tokenOpSig"),
    signWithdrawalFinalization: vi.fn(async () => "withdrawalFinSig"),
    signFrozenNotesRefundFinalization: vi.fn(async () => "frozenNotesRefundSig"),
    signFrozenDepositRefundFinalization: vi.fn(async () => "frozenDepositRefundSig"),
    signUnprocessedDepositRefundFinalization: vi.fn(async () => "unprocessedDepositRefundSig"),
    ...overrides,
  }
}

describe("RemoteTEESignerClient", () => {
  beforeEach(() => {
    vi.mocked(RemoteTeeSigner.connect).mockReset()
    vi.mocked(TEEPortalContract).mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("connect", () => {
    it("constructs TEEPortalContract from the viem client + portal address, then delegates to RemoteTeeSigner.connect with default 10s timeout", async () => {
      const fakePortal = { __tag: "portal" } as any
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => fakePortal)
      const fakeInner = makeFakeInnerSigner()
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(fakeInner as any)

      const ctx = makePortalContext()
      const client = await RemoteTEESignerClient.connect(
        "http://enclave/rpc",
        ctx,
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      expect(client).toBeInstanceOf(RemoteTEESignerClient)
      expect(TEEPortalContract).toHaveBeenCalledTimes(1)
      expect(TEEPortalContract).toHaveBeenCalledWith(FAKE_VIEM_CLIENT, FAKE_PORTAL_ADDRESS)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledTimes(1)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith("http://enclave/rpc", fakePortal, {
        timeoutMs: 10_000,
      })
    })

    it("honours an explicit timeoutMs override", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeInnerSigner())

      await RemoteTEESignerClient.connect(
        "http://enclave/rpc",
        makePortalContext(),
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
        { timeoutMs: 50 },
      )

      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith(
        "http://enclave/rpc",
        expect.any(Object),
        { timeoutMs: 50 },
      )
    })

    it("propagates connect errors (binding missing / PCR0 / attestation mismatch / network)", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockRejectedValueOnce(
        new Error("TEE 0xdead PCR0 not approved in portal"),
      )

      await expect(
        RemoteTEESignerClient.connect(
          "http://enclave/rpc",
          makePortalContext(),
          FAKE_VIEM_CLIENT,
          FAKE_PORTAL_ADDRESS,
        ),
      ).rejects.toThrow("PCR0 not approved")
    })
  })

  describe("getters", () => {
    it("delegates publicKey, ethAddress, encryptionPublicKey to the inner signer", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      const fakeInner = makeFakeInnerSigner()
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(fakeInner as any)

      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        makePortalContext(),
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      expect(client.publicKey).toBe(fakeInner.publicKey)
      expect(client.ethAddress).toBe(fakeInner.ethAddress)
      expect(client.encryptionPublicKey).toBe(fakeInner.encryptionPublicKey)
    })

    it("exposes portalContext as the constructor-supplied value", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeInnerSigner())

      const ctx = makePortalContext({ l1ChainId: 42n })
      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        ctx,
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      expect(client.portalContext).toBe(ctx)
    })
  })

  describe("signing delegation", () => {
    it("forwards every TeeSigner method to the inner signer and returns its result", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      const fakeInner = makeFakeInnerSigner()
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(fakeInner as any)

      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        makePortalContext(),
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      // signTokenOperation
      await expect(client.signTokenOperation({} as any)).resolves.toBe("tokenOpSig")
      expect(fakeInner.signTokenOperation).toHaveBeenCalledTimes(1)
      // signWithdrawalFinalization
      await expect(client.signWithdrawalFinalization({} as any)).resolves.toBe("withdrawalFinSig")
      expect(fakeInner.signWithdrawalFinalization).toHaveBeenCalledTimes(1)
      // signFrozenNotesRefundFinalization
      await expect(client.signFrozenNotesRefundFinalization({} as any)).resolves.toBe(
        "frozenNotesRefundSig",
      )
      expect(fakeInner.signFrozenNotesRefundFinalization).toHaveBeenCalledTimes(1)
      // signFrozenDepositRefundFinalization
      await expect(client.signFrozenDepositRefundFinalization({} as any)).resolves.toBe(
        "frozenDepositRefundSig",
      )
      expect(fakeInner.signFrozenDepositRefundFinalization).toHaveBeenCalledTimes(1)
      // signUnprocessedDepositRefundFinalization
      await expect(client.signUnprocessedDepositRefundFinalization({} as any)).resolves.toBe(
        "unprocessedDepositRefundSig",
      )
      expect(fakeInner.signUnprocessedDepositRefundFinalization).toHaveBeenCalledTimes(1)
    })
  })

  describe("withPortalContext", () => {
    it("returns the same client when the new context deep-equals the current one (no-op rebind)", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeInnerSigner())

      const ctx = makePortalContext()
      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        ctx,
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      // Build a structurally-equal but identity-different context (fresh objects with same string outputs).
      const sameCtx = makePortalContext()
      const result = client.withPortalContext(sameCtx)

      expect(result).toBe(client)
    })

    it("throws when the new context differs from the constructor's context", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeInnerSigner())

      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        makePortalContext(),
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      const differentCtx = makePortalContext({ l1ChainId: 999n })

      expect(() => client.withPortalContext(differentCtx)).toThrow(
        /baked at enclave boot and cannot be rebound/,
      )
    })

    it("error message names both stored and requested contexts", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeInnerSigner())

      const client = await RemoteTEESignerClient.connect(
        "http://e/rpc",
        makePortalContext({ l1ChainId: 100n }),
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )

      const differentCtx = makePortalContext({ l1ChainId: 999n })

      try {
        client.withPortalContext(differentCtx)
        throw new Error("should have thrown")
      } catch (err) {
        const message = (err as Error).message
        expect(message).toContain("l1ChainId=999")
        expect(message).toContain("l1ChainId=100")
      }
    })
  })
})
