import { describe, expect, it } from "vitest"
import {
  type Address,
  type Hex,
  concat,
  encodeFunctionData,
  pad,
  parseEther,
} from "viem"
import {
  OxideAccountAbi,
  OxideAccountFactoryAbi,
  buildUserOp,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeOxidePaymasterData,
  encodeSetData,
  encodeUpdateUserL2Address,
  encodeUserSignup,
  packPaymasterAndData,
  type Call,
  type PackedUserOperation,
} from "@oxide/l1-contracts"

import { XMTP_KV_KEY } from "@obsidion/core/oxide"

import { opAllowlist, type OpAllowlistConfig } from "../src/services/opAllowlist.js"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const SENDER = `0x${"33".repeat(20)}` as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const PAYMASTER = `0x${"44".repeat(20)}` as Address
const OTHER_PAYMASTER = `0x${"55".repeat(20)}` as Address
const FACTORY = `0x${"66".repeat(20)}` as Address
const ROGUE_FACTORY = `0x${"77".repeat(20)}` as Address
const BOOTSTRAP = `0x${"88".repeat(20)}` as Address

const CONFIG: OpAllowlistConfig = {
  registry: REGISTRY,
  paymaster: PAYMASTER,
  factory: FACTORY,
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

// The allowlist never checks r1-point validity (that is the contract's job at
// runtime), so any 32-byte coords encode a well-formed addAuthKey call.
const R1_KEY = { qx: `0x${"aa".repeat(32)}` as Hex, qy: `0x${"bb".repeat(32)}` as Hex }

function addAuthKeyCall(target: Address = SENDER, metadata: Hex = "0x", value = 0n): Call {
  return { target, value, data: encodeAddAuthKey(R1_KEY, metadata) }
}

// The allowlist checks only the setData key + value length, not the envelope
// signature, so any 86-byte value under the pinned key is a well-formed publish.
const VALID_BINDING = `0x${"cd".repeat(86)}` as Hex

function setDataCall(
  over: { target?: Address; key?: Hex; value?: Hex; callValue?: bigint } = {},
): Call {
  return {
    target: over.target ?? SENDER,
    value: over.callValue ?? 0n,
    data: encodeSetData(over.key ?? XMTP_KV_KEY, over.value ?? VALID_BINDING),
  }
}

function opOf(calls: Call[], over: Partial<PackedUserOperation> = {}): PackedUserOperation {
  const op = buildUserOp({ sender: SENDER, nonce: 0n, callData: encodeExecuteBatch(calls) })
  return { ...op, paymasterAndData: VALID_PM, ...over }
}

describe("opAllowlist", () => {
  it("accepts a well-formed userSignup op and extracts the name_hash + domain deadline", () => {
    const res = opAllowlist(opOf([userSignupCall()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
      expect(res.domainDeadline).toBe(9_999_999_999n)
    }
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

  it("accepts [userSignup, addAuthKey@sender] and extracts the same name_hash", () => {
    const res = opAllowlist(opOf([userSignupCall(), addAuthKeyCall()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
  })

  it("accepts [userSignup, setData@sender] writing the pinned XMTP key", () => {
    const res = opAllowlist(opOf([userSignupCall(), setDataCall()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
  })

  it("accepts [userSignup, addAuthKey, setData] and extracts the name_hash", () => {
    const res = opAllowlist(opOf([userSignupCall(), addAuthKeyCall(), setDataCall()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.nameHash?.toLowerCase()).toBe(NAME_HASH.toLowerCase())
  })

  it("accepts a setData value exactly at the 128-byte cap", () => {
    const atCap = setDataCall({ value: `0x${"cd".repeat(128)}` as Hex })
    expect(opAllowlist(opOf([userSignupCall(), atCap]), CONFIG).ok).toBe(true)
  })

  it("rejects a setData value one byte over the cap", () => {
    const overCap = setDataCall({ value: `0x${"cd".repeat(129)}` as Hex })
    expect(opAllowlist(opOf([userSignupCall(), overCap]), CONFIG).ok).toBe(false)
  })

  it("rejects a setData targeting an address other than the sender", () => {
    expect(opAllowlist(opOf([userSignupCall(), setDataCall({ target: REGISTRY })]), CONFIG).ok).toBe(
      false,
    )
  })

  it("rejects a setData carrying non-zero value", () => {
    expect(
      opAllowlist(opOf([userSignupCall(), setDataCall({ callValue: parseEther("1") })]), CONFIG).ok,
    ).toBe(false)
  })

  it("rejects [userSignup, setData, addAuthKey] (trailing calls out of order)", () => {
    expect(
      opAllowlist(opOf([userSignupCall(), setDataCall(), addAuthKeyCall()]), CONFIG).ok,
    ).toBe(false)
  })

  it("rejects two setData calls in one batch", () => {
    expect(opAllowlist(opOf([userSignupCall(), setDataCall(), setDataCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects a four-call batch", () => {
    expect(
      opAllowlist(opOf([userSignupCall(), addAuthKeyCall(), setDataCall(), setDataCall()]), CONFIG)
        .ok,
    ).toBe(false)
  })

  it("rejects the two calls in swapped order", () => {
    expect(opAllowlist(opOf([addAuthKeyCall(), userSignupCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects an addAuthKey targeting an address other than the sender", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall(REGISTRY)]), CONFIG).ok).toBe(false)
  })

  it("rejects a setData writing a key other than the pinned XMTP key", () => {
    const setData: Call = { target: SENDER, value: 0n, data: encodeSetData(`0x${"11".repeat(32)}` as Hex, "0x") }
    expect(opAllowlist(opOf([userSignupCall(), setData]), CONFIG).ok).toBe(false)
  })

  it("rejects an addAuthKey carrying non-zero value", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall(SENDER, "0x", parseEther("1"))]), CONFIG).ok).toBe(false)
  })

  it("rejects a duplicate userSignup as the second call", () => {
    expect(opAllowlist(opOf([userSignupCall(), userSignupCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects a three-call batch with a duplicate addAuthKey (no valid trailing setData)", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall(), addAuthKeyCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects an addAuthKey with non-empty metadata", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall(SENDER, `0x${"cd".repeat(4)}`)]), CONFIG).ok).toBe(false)
  })

  it("rejects an addAuthKey with oversized metadata without crashing", () => {
    expect(opAllowlist(opOf([userSignupCall(), addAuthKeyCall(SENDER, `0x${"ef".repeat(4096)}`)]), CONFIG).ok).toBe(
      false,
    )
  })

  it("rejects a second call whose data is shorter than a selector", () => {
    const stub: Call = { target: SENDER, value: 0n, data: "0x00" }
    expect(opAllowlist(opOf([userSignupCall(), stub]), CONFIG).ok).toBe(false)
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

  // ── updateUserL2Address (post-migration L2 address refresh) ──────────────
  const updateL2Call = (target: Address = REGISTRY, value = 0n): Call => ({
    target,
    value,
    data: encodeUpdateUserL2Address(`0x${"77".repeat(32)}` as Hex, 1_095_927_382n),
  })

  it("accepts a single updateUserL2Address op and ledgers no name_hash (and no deadline)", () => {
    const res = opAllowlist(opOf([updateL2Call()]), CONFIG)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.nameHash).toBeNull()
      expect(res.domainDeadline).toBeNull()
    }
  })

  it("rejects an updateUserL2Address whose target is not the Registry", () => {
    expect(opAllowlist(opOf([updateL2Call(SENDER)]), CONFIG).ok).toBe(false)
  })

  it("rejects a non-zero-value updateUserL2Address", () => {
    expect(opAllowlist(opOf([updateL2Call(REGISTRY, parseEther("1"))]), CONFIG).ok).toBe(false)
  })

  it("rejects [updateUserL2Address, <trailing>] — the update shape is single-call only", () => {
    expect(opAllowlist(opOf([updateL2Call(), addAuthKeyCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects [userSignup, updateUserL2Address] — not a sanctioned mixed shape", () => {
    expect(opAllowlist(opOf([userSignupCall(), updateL2Call()]), CONFIG).ok).toBe(false)
  })

  it("rejects an updateUserL2Address op with over-cap packed gas", () => {
    const op = buildUserOp({
      sender: SENDER,
      nonce: 0n,
      callData: encodeExecuteBatch([updateL2Call()]),
      gas: { callGasLimit: 2_000_000n },
    })
    expect(opAllowlist({ ...op, paymasterAndData: VALID_PM }, CONFIG).ok).toBe(false)
  })

  it("rejects an updateUserL2Address op naming a different paymaster", () => {
    const op = opOf([updateL2Call()], {
      paymasterAndData: packPaymasterAndData(OTHER_PAYMASTER, 100_000n, 50_000n, encodeOxidePaymasterData(0n, 0n)),
    })
    expect(opAllowlist(op, CONFIG).ok).toBe(false)
  })

  it("rejects a first call whose selector is neither userSignup nor updateUserL2Address", () => {
    expect(opAllowlist(opOf([addAuthKeyCall()]), CONFIG).ok).toBe(false)
  })

  it("rejects an updateUserL2Address selector with undecodable calldata", () => {
    const selector = updateL2Call().data.slice(0, 10) as Hex
    const bad: Call = { target: REGISTRY, value: 0n, data: `${selector}00` as Hex }
    expect(opAllowlist(opOf([bad]), CONFIG).ok).toBe(false)
  })
})

/**
 * `initCode` folds account creation into the op. The factory pin is the load-bearing check: an
 * arbitrary factory could deploy arbitrary code at the sender and have the paymaster pay for it.
 */
describe("opAllowlist — initCode (batched account creation)", () => {
  const deployData = encodeFunctionData({
    abi: OxideAccountFactoryAbi,
    functionName: "deploy",
    args: [BOOTSTRAP],
  })

  it("accepts our own factory's deploy(bootstrap)", () => {
    const op = opOf([userSignupCall()], { initCode: concat([FACTORY, deployData]) })
    expect(opAllowlist(op, CONFIG).ok).toBe(true)
  })

  it("still accepts an empty initCode (the account already exists)", () => {
    expect(opAllowlist(opOf([userSignupCall()], { initCode: "0x" }), CONFIG).ok).toBe(true)
  })

  it("rejects a rogue factory — the check that stops sponsored arbitrary code deployment", () => {
    const op = opOf([userSignupCall()], { initCode: concat([ROGUE_FACTORY, deployData]) })
    const res = opAllowlist(op, CONFIG)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toMatch(/factory/i)
  })

  it("rejects a non-deploy call on our own factory", () => {
    const predictData = encodeFunctionData({
      abi: OxideAccountFactoryAbi,
      functionName: "predictAccountAddress",
      args: [BOOTSTRAP],
    })
    const res = opAllowlist(opOf([userSignupCall()], { initCode: concat([FACTORY, predictData]) }), CONFIG)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toMatch(/deploy/i)
  })

  it("rejects an initCode shorter than an address", () => {
    expect(opAllowlist(opOf([userSignupCall()], { initCode: "0xdeadbeef" }), CONFIG).ok).toBe(false)
  })

  it("rejects an initCode whose factory calldata is undecodable", () => {
    const op = opOf([userSignupCall()], { initCode: concat([FACTORY, "0xdeadbeef" as Hex]) })
    expect(opAllowlist(op, CONFIG).ok).toBe(false)
  })

  // updateUserL2Address carries no nameHash, so it routes around the sponsorship ledger and the
  // per-device quota. An initCode there would let an attested device have the paymaster fund
  // unbounded account deployments whose update call then reverts (the fresh account holds no
  // record) — creation persists even when execution reverts, so the gas is spent either way.
  it("rejects an initCode on the unledgered updateUserL2Address shape, even for our own factory", () => {
    const updateL2Call = {
      target: REGISTRY,
      value: 0n,
      data: encodeUpdateUserL2Address(`0x${"77".repeat(32)}` as Hex, 1_095_927_382n),
    }
    const res = opAllowlist(opOf([updateL2Call], { initCode: concat([FACTORY, deployData]) }), CONFIG)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toMatch(/initCode/i)
  })
})
