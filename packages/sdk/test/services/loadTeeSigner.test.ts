import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Mock the vendor modules. `RemoteTeeSigner.connect` is what does the real
// work (HTTP roundtrip + attestation cross-check); the vendor already tests
// that behaviour. Our wrapper's responsibility is: build the portal, plumb
// the URL + timeout, and propagate errors. Test the boundary, not the
// upstream business logic.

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
import { _loadTeeSignerFromPortal, loadTeeSigner } from "../../src/services/teeOperation.js"
import { ServiceBase } from "../../src/services/ServiceBase.js"
import type { TeeSigner } from "@oxide/tee/types.js"

const FAKE_PORTAL_ADDRESS = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3" as const
const FAKE_VIEM_CLIENT = { chain: { id: 11155111 } } as any

function makeFakeSigner(overrides: Partial<TeeSigner> = {}): TeeSigner {
  return {
    publicKey: { x: 0n, y: 0n } as any,
    ethAddress: { toString: () => "0xabcd" } as any,
    encryptionPublicKey: {} as any,
    signTokenOperation: vi.fn(),
    signExitFinalization: vi.fn(),
    signFrozenExitFinalization: vi.fn(),
    signForcedExitFinalization: vi.fn(),
    ...overrides,
  } as TeeSigner
}

describe("loadTeeSigner (SDK helper)", () => {
  beforeEach(() => {
    vi.mocked(RemoteTeeSigner.connect).mockReset()
    vi.mocked(TEEPortalContract).mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("_loadTeeSignerFromPortal (internal)", () => {
    it("delegates to RemoteTeeSigner.connect with default 10s timeout", async () => {
      const fakePortal = { __tag: "portal" } as any
      const fakeSigner = makeFakeSigner()
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(fakeSigner as any)

      const result = await _loadTeeSignerFromPortal("http://enclave/rpc", fakePortal)

      expect(result).toBe(fakeSigner)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledTimes(1)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith(
        "http://enclave/rpc",
        fakePortal,
        { timeoutMs: 10_000 },
      )
    })

    it("honours an explicit timeoutMs override", async () => {
      const fakePortal = { __tag: "portal" } as any
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeSigner() as any)

      await _loadTeeSignerFromPortal("http://enclave/rpc", fakePortal, { timeoutMs: 50 })

      expect(RemoteTeeSigner.connect).toHaveBeenCalledTimes(1)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith(
        "http://enclave/rpc",
        fakePortal,
        { timeoutMs: 50 },
      )
    })

    it("propagates errors from RemoteTeeSigner.connect (does not swallow)", async () => {
      const fakePortal = { __tag: "portal" } as any
      const bindingMissing = new Error("TEE 0xabcd not registered in portal")
      vi.mocked(RemoteTeeSigner.connect).mockRejectedValueOnce(bindingMissing)

      await expect(_loadTeeSignerFromPortal("http://enclave/rpc", fakePortal)).rejects.toThrow(
        "TEE 0xabcd not registered in portal",
      )
    })

    it("propagates timeout / abort errors", async () => {
      const fakePortal = { __tag: "portal" } as any
      vi.mocked(RemoteTeeSigner.connect).mockRejectedValueOnce(
        new Error("Enclave RPC timed out after 50ms"),
      )

      await expect(
        _loadTeeSignerFromPortal("http://enclave/rpc", fakePortal, { timeoutMs: 50 }),
      ).rejects.toThrow("Enclave RPC timed out after 50ms")
    })
  })

  describe("loadTeeSigner (public wrapper)", () => {
    it("constructs TEEPortalContract from the viem client + portal address", async () => {
      const fakePortal = { __tag: "portal" } as any
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => fakePortal)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeSigner() as any)

      await loadTeeSigner("http://enclave/rpc", FAKE_PORTAL_ADDRESS, FAKE_VIEM_CLIENT)

      expect(TEEPortalContract).toHaveBeenCalledTimes(1)
      expect(TEEPortalContract).toHaveBeenCalledWith(
        FAKE_VIEM_CLIENT,
        FAKE_PORTAL_ADDRESS,
      )
      // and the constructed portal flows into connect()
      expect(RemoteTeeSigner.connect).toHaveBeenCalledTimes(1)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith(
        "http://enclave/rpc",
        fakePortal,
        { timeoutMs: 10_000 },
      )
    })

    it("returns the signer from RemoteTeeSigner.connect on success", async () => {
      const fakeSigner = makeFakeSigner()
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(fakeSigner as any)

      const result = await loadTeeSigner("http://e/rpc", FAKE_PORTAL_ADDRESS, FAKE_VIEM_CLIENT)
      expect(result).toBe(fakeSigner)
    })

    it("threads the timeoutMs override through to connect", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockResolvedValueOnce(makeFakeSigner() as any)

      await loadTeeSigner("http://e/rpc", FAKE_PORTAL_ADDRESS, FAKE_VIEM_CLIENT, {
        timeoutMs: 2500,
      })

      expect(RemoteTeeSigner.connect).toHaveBeenCalledTimes(1)
      expect(RemoteTeeSigner.connect).toHaveBeenCalledWith(
        "http://e/rpc",
        expect.any(Object),
        { timeoutMs: 2500 },
      )
    })

    it("propagates connect errors (PCR0 / binding / attestation mismatch / network)", async () => {
      vi.mocked(TEEPortalContract).mockImplementationOnce(() => ({}) as any)
      vi.mocked(RemoteTeeSigner.connect).mockRejectedValueOnce(
        new Error("TEE 0xdead PCR0 not approved in portal"),
      )

      await expect(
        loadTeeSigner("http://e/rpc", FAKE_PORTAL_ADDRESS, FAKE_VIEM_CLIENT),
      ).rejects.toThrow("PCR0 not approved")
    })
  })
})

describe("ServiceBase.setTeeSigner clear path", () => {
  // Concrete subclass — ServiceBase is abstract on the `wallet` field type
  // (ObsidionWallet); we only need a smoke harness around setTeeSigner /
  // getTeeSigner here, so the wallet value is irrelevant.
  class TestService extends ServiceBase {
    constructor() {
      super({} as any)
    }
    /** Expose the protected getTeeSigner for the assertion. */
    public probe(): TeeSigner {
      return (this as any).getTeeSigner()
    }
  }

  it("setTeeSigner(undefined) clears a previously-wired signer", () => {
    const service = new TestService()
    const signer = makeFakeSigner()

    service.setTeeSigner(signer)
    expect(service.probe()).toBe(signer)

    service.setTeeSigner(undefined)
    expect(() => service.probe()).toThrow(/TEE signer not wired/)
  })

  it("setTeeSigner(signer) replaces a previously-wired signer", () => {
    const service = new TestService()
    const signerA = makeFakeSigner({ signTokenOperation: vi.fn() as any })
    const signerB = makeFakeSigner({ signTokenOperation: vi.fn() as any })

    service.setTeeSigner(signerA)
    expect(service.probe()).toBe(signerA)

    service.setTeeSigner(signerB)
    expect(service.probe()).toBe(signerB)
  })
})
