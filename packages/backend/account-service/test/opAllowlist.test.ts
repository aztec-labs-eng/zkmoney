import { describe, expect, it } from "vitest"
import {
  type Address,
  type Hex,
  encodeFunctionData,
  pad,
  parseEther,
} from "viem"
import {
  OxideAccountAbi,
  buildUserOp,
  encodeExecuteBatch,
  encodeOxidePaymasterData,
  encodeUserSignup,
  packPaymasterAndData,
  type Call,
  type PackedUserOperation,
} from "@oxide/l1-contracts"

import { opAllowlist, type OpAllowlistConfig } from "../src/services/opAllowlist.js"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const SENDER = `0x${"33".repeat(20)}` as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const PAYMASTER = `0x${"44".repeat(20)}` as Address
const OTHER_PAYMASTER = `0x${"55".repeat(20)}` as Address

const CONFIG: OpAllowlistConfig = {
  registry: REGISTRY,
  paymaster: PAYMASTER,
  gasCaps: {
    maxVerificationGasLimit: 500_000n,
    maxCallGasLimit: 1_000_000n,
    maxPreVerificationGas: 500_000n,
    maxFeePerGas: 200_000_000_000n,
    maxPriorityFeePerGas: 20_000_000_000n,
  },
  paymasterVerificationGasLimit: 100_000n,
  paymasterPostOpGasLimit: 50_000n,
}

// The allowlist always runs on a sponsored op (server stub at sign, full data at
// relay), so a well-formed op carries our paymaster's slice. Attach it by default.
const VALID_PM = packPaymasterAndData(PAYMASTER, 100_000n, 50_000n, encodeOxidePaymasterData(0n, 0n))

function userSignupCall(target: Address = REGISTRY, value = 0n): Call {
  const data = encodeUserSignup(
    {
      nameHash: NAME_HASH,
      l2Address: `0x${"00".repeat(32)}` as Hex,
      rollupVersion: 1n,
      stealthPublicKey: { x: 0n, y: 0n },
      resolver: `0x${"00".repeat(20)}` as Address,
    },
    { nonce: 1n, deadline: 9_999_999_999n, signature: `0x${"cc".repeat(65)}` as Hex },
  )
  return { target, value, data }
}

function opOf(calls: Call[], over: Partial<PackedUserOperation> = {}): PackedUserOperation {
  const op = buildUserOp({ sender: SENDER, nonce: 0n, callData: encodeExecuteBatch(calls) })
  return { ...op, paymasterAndData: VALID_PM, ...over }
}

describe("opAllowlist", () => {
  it("accepts a well-formed userSignup op and extracts the name_hash", () => {
    const res = opAllowlist(opOf([userSignupCall()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
  })

  it("rejects a non-execute outer call", () => {
    const op = opOf([userSignupCall()], { callData: userSignupCall().data })
    expect(opAllowlist(op, CONFIG).ok).toBe(false)
  })

  it("rejects a wrong execute mode", () => {
    // Re-wrap with a non-batch mode by hand-encoding execute with a bad mode.
    const data = encodeFunctionData({
      abi: OxideAccountAbi,
      functionName: "execute",
      args: [pad("0x02", { size: 32, dir: "right" }), "0x"],
    })
    expect(opAllowlist(opOf([userSignupCall()], { callData: data }), CONFIG).ok).toBe(false)
  })

  it("rejects a userSignup whose target is not the Registry", () => {
    expect(opAllowlist(opOf([userSignupCall(SENDER)]), CONFIG).ok).toBe(false)
  })

  it("rejects a non-zero value call", () => {
    expect(opAllowlist(opOf([userSignupCall(REGISTRY, parseEther("1"))]), CONFIG).ok).toBe(false)
  })

  it("rejects an empty batch", () => {
    expect(opAllowlist(opOf([]), CONFIG).ok).toBe(false)
  })

  it("rejects a smuggled second inner call", () => {
    expect(opAllowlist(opOf([userSignupCall(), userSignupCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects a non-empty initCode", () => {
    expect(opAllowlist(opOf([userSignupCall()], { initCode: "0xdead" }), CONFIG).ok).toBe(false)
  })

  it("rejects each over-cap packed gas field", () => {
    const over = (gas: Parameters<typeof buildUserOp>[0]["gas"]) => {
      const op = buildUserOp({ sender: SENDER, nonce: 0n, callData: encodeExecuteBatch([userSignupCall()]), gas })
      return opAllowlist(op, CONFIG).ok
    }
    expect(over({ verificationGasLimit: 600_000n })).toBe(false)
    expect(over({ callGasLimit: 2_000_000n })).toBe(false)
    expect(over({ preVerificationGas: 600_000n })).toBe(false)
    expect(over({ maxFeePerGas: 300_000_000_000n })).toBe(false)
    expect(over({ maxPriorityFeePerGas: 30_000_000_000n })).toBe(false)
  })

  it("rejects an over-cap paymaster gas slice", () => {
    const op = opOf([userSignupCall()], {
      paymasterAndData: packPaymasterAndData(PAYMASTER, 200_000n, 50_000n, encodeOxidePaymasterData(0n, 0n)),
    })
    expect(opAllowlist(op, CONFIG).ok).toBe(false)
  })

  it("rejects a paymasterAndData that names a different paymaster", () => {
    const op = opOf([userSignupCall()], {
      paymasterAndData: packPaymasterAndData(OTHER_PAYMASTER, 100_000n, 50_000n, encodeOxidePaymasterData(0n, 0n)),
    })
    expect(opAllowlist(op, CONFIG).ok).toBe(false)
  })

  it("rejects a missing paymasterAndData", () => {
    expect(opAllowlist(opOf([userSignupCall()], { paymasterAndData: "0x" }), CONFIG).ok).toBe(false)
  })
})
