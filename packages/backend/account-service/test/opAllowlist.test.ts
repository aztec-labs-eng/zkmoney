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

const CONFIG: OpAllowlistConfig = {
  registry: REGISTRY,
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

function addAuthKeyCall(target: Address = SENDER, value = 0n): Call {
  const data = encodeFunctionData({
    abi: OxideAccountAbi,
    functionName: "addAuthKey",
    args: [{ qx: `0x${"01".repeat(32)}` as Hex, qy: `0x${"02".repeat(32)}` as Hex }, "0x"],
  })
  return { target, value, data }
}

function removeAuthKeyCall(): Call {
  const data = encodeFunctionData({
    abi: OxideAccountAbi,
    functionName: "removeAuthKey",
    args: [0n, { qx: `0x${"01".repeat(32)}` as Hex, qy: `0x${"02".repeat(32)}` as Hex }],
  })
  return { target: SENDER, value: 0n, data }
}

function opOf(calls: Call[], over: Partial<PackedUserOperation> = {}): PackedUserOperation {
  const op = buildUserOp({ sender: SENDER, nonce: 0n, callData: encodeExecuteBatch(calls) })
  return { ...op, ...over }
}

describe("opAllowlist", () => {
  it("accepts a well-formed userSignup op and extracts the name_hash", () => {
    const res = opAllowlist(opOf([userSignupCall()]), "userSignup", CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
  })

  it("accepts a well-formed addAuthKey-on-self op with no name_hash", () => {
    const res = opAllowlist(opOf([addAuthKeyCall()]), "addAuthKey", CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash).toBeNull()
  })

  it("rejects a non-execute outer call", () => {
    const op = opOf([userSignupCall()], { callData: addAuthKeyCall().data })
    expect(opAllowlist(op, "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects a wrong execute mode", () => {
    // Re-wrap with a non-batch mode by hand-encoding execute with a bad mode.
    const data = encodeFunctionData({
      abi: OxideAccountAbi,
      functionName: "execute",
      args: [pad("0x02", { size: 32, dir: "right" }), "0x"],
    })
    expect(opAllowlist(opOf([userSignupCall()], { callData: data }), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects a userSignup whose target is not the Registry", () => {
    expect(opAllowlist(opOf([userSignupCall(SENDER)]), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects an addAuthKey whose target is not the account itself", () => {
    expect(opAllowlist(opOf([addAuthKeyCall(REGISTRY)]), "addAuthKey", CONFIG).ok).toBe(false)
  })

  it("rejects removeAuthKey (never sponsored)", () => {
    expect(opAllowlist(opOf([removeAuthKeyCall()]), "addAuthKey", CONFIG).ok).toBe(false)
  })

  it("rejects a non-zero value call", () => {
    expect(opAllowlist(opOf([userSignupCall(REGISTRY, parseEther("1"))]), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects an empty batch", () => {
    expect(opAllowlist(opOf([]), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects a smuggled second inner call", () => {
    expect(opAllowlist(opOf([userSignupCall(), userSignupCall()]), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects a mixed batch (userSignup + addAuthKey)", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall()]), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects a non-empty initCode", () => {
    expect(opAllowlist(opOf([userSignupCall()], { initCode: "0xdead" }), "userSignup", CONFIG).ok).toBe(false)
  })

  it("rejects each over-cap packed gas field", () => {
    const over = (gas: Parameters<typeof buildUserOp>[0]["gas"]) => {
      const op = buildUserOp({ sender: SENDER, nonce: 0n, callData: encodeExecuteBatch([userSignupCall()]), gas })
      return opAllowlist(op, "userSignup", CONFIG).ok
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
    expect(opAllowlist(op, "userSignup", CONFIG).ok).toBe(false)
  })
})
