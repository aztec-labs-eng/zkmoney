/**
 * Unit test for `ObsidionWallet.getDefaultSendOptions` fail-closed behavior.
 *
 * Verifies the typed `FeeUnavailableError` shape across the matrix in the plan:
 *   - feeService null
 *   - feeService set, sponsorZkProvider absent
 *   - feeService set, provider returns null
 *   - feeService set, provider throws
 *   - feeService set, provider returns method
 *   - OBSIDION_FPC address missing (Branch 1 fallthrough → Branch 2 typed throw)
 *
 * Uses a mock PXE / mock node (no sandbox), mirroring the style of
 * `pending-tx-store-di.test.ts`. The contract address registry is mocked via
 * `ContractService.getInstance()` substitution.
 */
import { GasSettings } from "@aztec/stdlib/gas"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/curves/bn254"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { ClientFeeService, type SponsorZkProvider } from "../../src/services/ClientFeeService.js"
import { FeeUnavailableError } from "../../src/obsidion/FeeUnavailableError.js"
import { FPCPaymentType, Visibility } from "@obsidion/core/constants"
import { ContractService } from "@obsidion/contracts"

// ─── Helpers ───────────────────────────────────────────────────────────────

class FakeFeeMethod implements FeePaymentMethod {
  constructor(private feePayer: AztecAddress) {}
  async getAsset(): Promise<AztecAddress> {
    return AztecAddress.ZERO
  }
  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.feePayer)
  }
  async getExecutionPayload(): Promise<ExecutionPayload> {
    return new ExecutionPayload([], [], [], [], this.feePayer)
  }
  getGasSettings(): GasSettings | undefined {
    return undefined
  }
}

function makeStubProvider(opts: {
  returnNull?: boolean
  throws?: Error
  method?: FeePaymentMethod
}): SponsorZkProvider {
  return {
    async createPaymentMethod() {
      if (opts.throws) throw opts.throws
      if (opts.returnNull) return null
      return opts.method ?? new FakeFeeMethod(AztecAddress.ZERO)
    },
  }
}

const stubPxe = {} as any
const stubNode = {
  getNodeInfo: async () => ({ l1ChainId: 1n, rollupVersion: 1n }),
  getCurrentMinFees: async () => ({ mul: (_n: number) => 0n }) as any,
} as any

const stubGas = GasSettings.empty()

function makeWallet(feeService: ClientFeeService | null) {
  // Bypass the public constructor signature concerns; the unit under test
  // only reads `this.feeService` and (via getGasSettings) `this.node`.
  const wallet = new ObsidionWallet(stubPxe, stubNode)
  if (feeService) wallet.setFeeService(feeService)
  return wallet
}

// Pass an explicit gasSettings on every call so we don't hit the node stub's
// `getCurrentMinFees` path (which would need a full GasFees fixture).
const passOpts = (extra?: Partial<{ fpcPaymentType: FPCPaymentType; visibility: Visibility }>) =>
  ({ gasSettings: stubGas, ...(extra ?? {}) }) as any

const OBSIDION_FPC_ADDR = AztecAddress.fromBigIntUnsafe(0x10n)
const SPONSOR_FPC_ADDR = AztecAddress.fromBigIntUnsafe(0x20n)

// ─── ContractService mock ──────────────────────────────────────────────────

let contractServiceGetAddress: (name: string) => Promise<AztecAddress | undefined>

beforeEach(() => {
  // Default: all FPC addresses present.
  contractServiceGetAddress = async (name: string) => {
    if (name.toLowerCase().includes("obsidion")) return OBSIDION_FPC_ADDR
    if (name.toLowerCase().includes("sponsor")) return SPONSOR_FPC_ADDR
    // USDC / EURC / any other FPC contract — return a sentinel address.
    return AztecAddress.fromBigIntUnsafe(0x30n)
  }
  vi.spyOn(ContractService, "getInstance").mockImplementation(
    () =>
      ({
        getContractAddress: (name: string) => contractServiceGetAddress(name),
      }) as any,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ─── Tests ────────────────────────────────────────────────────────────────

describe("ObsidionWallet.getDefaultSendOptions — typed fail-closed", () => {
  const from = AztecAddress.fromBigIntUnsafe(0x42n)

  it("throws FeeUnavailableError('feeService-not-configured') when feeService is null", async () => {
    const wallet = makeWallet(null)
    await expect(wallet.getDefaultSendOptions(from, passOpts())).rejects.toThrow(FeeUnavailableError)
    await expect(wallet.getDefaultSendOptions(from, passOpts())).rejects.toMatchObject({
      reason: "feeService-not-configured",
    })
  })

  it("throws FeeUnavailableError('feeService-not-configured') when feeService is set but sponsorZkProvider is null", async () => {
    const feeService = new ClientFeeService()
    // intentionally no setSponsorZkProvider call
    const wallet = makeWallet(feeService)

    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(from, passOpts())
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(FeeUnavailableError)
    expect((caught as FeeUnavailableError).reason).toBe("feeService-not-configured")
  })

  it("throws FeeUnavailableError('sponsor-zk-unavailable') when provider returns null (no cause)", async () => {
    const feeService = new ClientFeeService()
    feeService.setSponsorZkProvider(makeStubProvider({ returnNull: true }))
    const wallet = makeWallet(feeService)

    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(from, passOpts())
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(FeeUnavailableError)
    expect((caught as FeeUnavailableError).reason).toBe("sponsor-zk-unavailable")
    expect((caught as FeeUnavailableError).cause).toBeUndefined()
  })

  it("throws FeeUnavailableError('sponsor-zk-unavailable') with preserved cause when provider throws", async () => {
    const original = new Error("attestation network timeout")
    const feeService = new ClientFeeService()
    feeService.setSponsorZkProvider(makeStubProvider({ throws: original }))
    const wallet = makeWallet(feeService)

    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(from, passOpts())
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(FeeUnavailableError)
    expect((caught as FeeUnavailableError).reason).toBe("sponsor-zk-unavailable")
    expect((caught as FeeUnavailableError).cause).toBe(original)
  })

  it("returns the provider's method when sponsor-zk is available", async () => {
    const method = new FakeFeeMethod(OBSIDION_FPC_ADDR)
    const feeService = new ClientFeeService()
    feeService.setSponsorZkProvider(makeStubProvider({ method }))
    const wallet = makeWallet(feeService)

    const result = await wallet.getDefaultSendOptions(from, passOpts())
    expect(result.fee?.paymentMethod).toBe(method)
  })

  it("falls through to Branch 2 typed throw when OBSIDION_FPC address is missing", async () => {
    contractServiceGetAddress = async (name: string) => {
      // Only sponsorFPC present; OBSIDION_FPC absent.
      if (name.toLowerCase().includes("sponsor")) return SPONSOR_FPC_ADDR
      return undefined
    }
    const feeService = new ClientFeeService()
    feeService.setSponsorZkProvider(makeStubProvider({ method: new FakeFeeMethod(OBSIDION_FPC_ADDR) }))
    const wallet = makeWallet(feeService)

    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(from, passOpts())
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(FeeUnavailableError)
    expect((caught as FeeUnavailableError).reason).toBe("feeService-not-configured")
  })

  it("throws typed even when BOTH OBSIDION_FPC and sponsorFPC addresses are missing", async () => {
    // Codex MUST-FIX coverage: Branch 2's SPONSOR_FPC arm must throw typed
    // FeeUnavailableError BEFORE attempting to resolve sponsorFPC, so the
    // typed-error contract holds even when sponsorFPC is also absent.
    contractServiceGetAddress = async () => undefined
    const feeService = new ClientFeeService()
    feeService.setSponsorZkProvider(makeStubProvider({ method: new FakeFeeMethod(OBSIDION_FPC_ADDR) }))
    const wallet = makeWallet(feeService)

    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(from, passOpts())
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(FeeUnavailableError)
    expect((caught as FeeUnavailableError).reason).toBe("feeService-not-configured")
  })

  it("USDC public path returns a payment method regardless of feeService state", async () => {
    const wallet = makeWallet(null) // even with no feeService, USDC path is unchanged
    const result = await wallet.getDefaultSendOptions(
      from,
      passOpts({ fpcPaymentType: FPCPaymentType.USDC, visibility: Visibility.PUBLIC }),
    )
    expect(result.fee?.paymentMethod).toBeDefined()
  })

  it("USDC private path returns a payment method (different constructor than public)", async () => {
    const wallet = makeWallet(null)
    const result = await wallet.getDefaultSendOptions(
      from,
      passOpts({ fpcPaymentType: FPCPaymentType.USDC, visibility: Visibility.PRIVATE }),
    )
    expect(result.fee?.paymentMethod).toBeDefined()
    // Sanity that the public/private branch isn't accidentally wired to the same
    // constructor in a future refactor: PrivateFeePaymentMethod and
    // PublicFeePaymentMethod have different class names.
    const cls = result.fee?.paymentMethod?.constructor.name
    expect(cls).toBe("PrivateFeePaymentMethod")
  })

  it("unrelated runtime errors (missing USDC FPC address) do NOT wrap in FeeUnavailableError", async () => {
    // Negative-direction assertion: the typed-error guarantee applies to
    // sponsor-zk paths only. A missing USDC FPC address should propagate as
    // the original `Error("FPC address not found...")`, NOT a typed
    // FeeUnavailableError. If a future refactor broadens the typed throw, this
    // test catches it.
    contractServiceGetAddress = async (name: string) => {
      if (name.toLowerCase().includes("obsidion")) return OBSIDION_FPC_ADDR
      if (name.toLowerCase().includes("sponsor")) return SPONSOR_FPC_ADDR
      // USDC absent
      return undefined
    }
    const wallet = makeWallet(null)
    let caught: unknown
    try {
      await wallet.getDefaultSendOptions(
        from,
        passOpts({ fpcPaymentType: FPCPaymentType.USDC, visibility: Visibility.PUBLIC }),
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(Error)
    expect(caught).not.toBeInstanceOf(FeeUnavailableError)
    expect((caught as Error).message).toMatch(/FPC address not found/)
  })
})
