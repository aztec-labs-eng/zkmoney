/**
 * Tier-A op allowlist (plan §4.3) — a neutral module shared by the paymaster
 * `sponsor` (sign-time) and the bundler `bundle` (relay-time) so the two call
 * sites can never drift. It is the security core: it bounds *what op* the
 * paymaster will pay for and *at what gas*.
 *
 * A sponsorable op is an ERC-7821 batch (`execute(mode, executionData)`) in one
 * of exactly four shapes — `[userSignup]` optionally followed, IN ORDER, by an
 * `addAuthKey` then a `setData`:
 *   1. `[userSignup]`
 *   2. `[userSignup, addAuthKey]`
 *   3. `[userSignup, setData]`
 *   4. `[userSignup, addAuthKey, setData]`
 * `addAuthKey` (on the sender, empty metadata) installs the account's first r1
 * key; `setData` (on the sender, zero value) writes ONLY the pinned XMTP binding
 * key with a length-capped value. Together they let a k1-bootstrapped account
 * claim its name, install its passkey, and publish its XMTP address in one
 * popup-free sponsored op. Call 0 is always the name claim (its `name_hash` is
 * ledgered). The `addAuthKey` empty-metadata bound and the `setData`
 * pinned-key + length bound are load-bearing: without them a trailing call would
 * smuggle an arbitrary sponsored storage write. A swapped or duplicated
 * `userSignup`, a wrong-target/selector trailing call, non-empty `addAuthKey`
 * metadata, a `setData` to any other key / over cap / non-zero value, calls out
 * of order, extra calls, and empty / smuggled / mixed batches are all rejected.
 */

import {
  type AbiFunction,
  type Address,
  type Hex,
  decodeAbiParameters,
  decodeFunctionData,
  getAbiItem,
  getAddress,
  pad,
  parseAbiParameters,
  size,
  slice,
  toFunctionSelector,
} from "viem"
import {
  OxideAccountAbi,
  OxideAccountFactoryAbi,
  AccountRegistryAbi,
  type PackedUserOperation,
} from "@oxide/l1-contracts"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"
import type { GasCaps } from "../config.js"

export interface OpAllowlistConfig {
  registry: Address
  /** The OxidePaymaster this service signs for; a relayed op must name exactly it. */
  paymaster: Address
  /** The OxideAccountFactory; the ONLY factory an op's `initCode` may name. */
  factory: Address
  gasCaps: GasCaps
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint
}

export type OpAllowlistResult =
  | {
      ok: true
      nameHash: Hex | null
      /** The userSignup NameClaim deadline (unix seconds); null for update ops. The sponsor caps
       *  each grant's validUntil against it — the Registry checks it at execution time, where a
       *  revert still charges the paymaster. */
      domainDeadline: bigint | null
    }
  | { ok: false; reason: string }

// ERC-7821 single-batch mode (CALLTYPE_BATCH, EXECTYPE_DEFAULT, no opData) —
// module-private in the pin (account.ts), redefined here for the decode check.
const EXECUTE_BATCH_MODE = pad("0x01", { size: 32, dir: "right" })

const sel = (abi: readonly unknown[], name: string): Hex =>
  toFunctionSelector(getAbiItem({ abi, name } as any) as AbiFunction)

const USER_SIGNUP_SELECTOR = sel(AccountRegistryAbi, "userSignup")
const UPDATE_L2_ADDRESS_SELECTOR = sel(AccountRegistryAbi, "updateUserL2Address")
const ADD_AUTH_KEY_SELECTOR = sel(OxideAccountAbi, "addAuthKey")
const SET_DATA_SELECTOR = sel(OxideAccountAbi, "setData")

// The pinned XMTP binding is the ONLY key a sponsored setData may write, and its
// value is length-capped so the sponsored storage write stays bounded. 128 bytes
// covers the 86-byte v1 envelope with margin; any growth past the cap is a
// service-first deploy (raise this before shipping a client that emits it).
const MAX_XMTP_BINDING_BYTES = 128

const reject = (reason: string): OpAllowlistResult => ({ ok: false, reason })

type InnerCall = { target: Address; value: bigint; data: Hex }

const selectorOf = (data: Hex): Hex => (size(data) >= 4 ? slice(data, 0, 4) : "0x")

/**
 * Validate an op's `initCode`, which folds account creation into the op so the EntryPoint creates
 * the account and executes the batch in one tx. Returns a reject reason or null.
 *
 * The load-bearing check is the FACTORY: an arbitrary factory could deploy arbitrary code at the
 * sender address and have the paymaster pay for it, so only the configured OxideAccountFactory —
 * and only its `deploy(bootstrap)` — may appear. Binding the created address to `op.sender` is NOT
 * checked here: the EntryPoint already enforces it ("AA14 initCode must return sender"), and doing
 * it here would need a chain read this allowlist deliberately stays free of.
 */
function checkInitCode(initCode: Hex, factory: Address): string | null {
  if (size(initCode) < 20) return "initCode must be at least 20 bytes (factory ++ calldata)"
  if (getAddress(slice(initCode, 0, 20)) !== getAddress(factory)) {
    return "initCode factory is not the configured account factory"
  }
  try {
    const decoded = decodeFunctionData({ abi: OxideAccountFactoryAbi, data: slice(initCode, 20) })
    if (decoded.functionName !== "deploy") return `initCode calls ${decoded.functionName}, not deploy`
  } catch {
    return "initCode calldata is not a decodable factory call"
  }
  return null
}

/** Validate a trailing `addAuthKey` on the sender with empty metadata. Returns a reject reason or null. */
function checkAddAuthKey(call: InnerCall, sender: Address): string | null {
  if (call.value !== 0n) return "addAuthKey call must carry zero value"
  if (getAddress(call.target) !== getAddress(sender))
    return "addAuthKey target is not the sender account"
  if (selectorOf(call.data) !== ADD_AUTH_KEY_SELECTOR)
    return "trailing addAuthKey selector mismatch"
  try {
    const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: call.data })
    if (decoded.functionName !== "addAuthKey") return "trailing call is not addAuthKey"
    if (size(decoded.args[1] as Hex) !== 0) return "addAuthKey metadata must be empty"
  } catch {
    return "addAuthKey calldata is not decodable"
  }
  return null
}

/** Validate a trailing `setData` on the sender writing ONLY the pinned XMTP key, value ≤ cap. */
function checkSetData(call: InnerCall, sender: Address): string | null {
  if (call.value !== 0n) return "setData call must carry zero value"
  if (getAddress(call.target) !== getAddress(sender))
    return "setData target is not the sender account"
  if (selectorOf(call.data) !== SET_DATA_SELECTOR) return "trailing setData selector mismatch"
  try {
    const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: call.data })
    if (decoded.functionName !== "setData") return "trailing call is not setData"
    const key = decoded.args[0] as Hex
    const value = decoded.args[1] as Hex
    if (key.toLowerCase() !== XMTP_KV_KEY.toLowerCase())
      return "setData key is not the pinned XMTP binding key"
    if (size(value) > MAX_XMTP_BINDING_BYTES) return "setData value exceeds the XMTP binding cap"
  } catch {
    return "setData calldata is not decodable"
  }
  return null
}

/**
 * Validate a `userSignup`-led batch (the four sanctioned shapes): `[userSignup]`
 * optionally followed IN ORDER by `addAuthKey` then `setData`. Returns the
 * ledgered `nameHash` on success. Caller has already matched call 0's selector.
 */
function checkSignupBatch(
  calls: readonly InnerCall[],
  registry: Address,
  sender: Address,
): OpAllowlistResult {
  if (calls.length > 3)
    return reject(`userSignup batch must hold one to three calls (got ${calls.length})`)

  const signupCall = calls[0]
  if (signupCall.value !== 0n) return reject("sponsored call must carry zero value")
  if (getAddress(signupCall.target) !== getAddress(registry)) {
    return reject("userSignup target is not the Registry")
  }
  let nameHash: Hex
  let domainDeadline: bigint
  try {
    const inner = decodeFunctionData({ abi: AccountRegistryAbi, data: signupCall.data })
    const user = inner.args[0] as { nameHash: Hex }
    const domainAuth = inner.args[1] as { deadline: bigint }
    nameHash = user.nameHash
    domainDeadline = domainAuth.deadline
  } catch {
    return reject("userSignup calldata is not decodable")
  }

  // Trailing calls, IN ORDER: an optional addAuthKey then an optional setData on
  // the sender. Any other ordering or combination is rejected here.
  const trailing = calls.slice(1)
  if (trailing.length === 1) {
    const selector = selectorOf(trailing[0].data)
    if (selector === ADD_AUTH_KEY_SELECTOR) {
      const reason = checkAddAuthKey(trailing[0], sender)
      if (reason) return reject(reason)
    } else if (selector === SET_DATA_SELECTOR) {
      const reason = checkSetData(trailing[0], sender)
      if (reason) return reject(reason)
    } else {
      return reject("second call is neither addAuthKey nor setData")
    }
  } else if (trailing.length === 2) {
    const addReason = checkAddAuthKey(trailing[0], sender)
    if (addReason) return reject(addReason)
    const setReason = checkSetData(trailing[1], sender)
    if (setReason) return reject(setReason)
  }
  return { ok: true, nameHash, domainDeadline }
}

/**
 * Validate a post-migration `updateUserL2Address` op: a SINGLE call on the
 * Registry, zero value, decodable. It carries no name claim (no nameHash to
 * ledger). Returns a reject reason or null. The gas/paymaster caps are applied
 * by the shared block in `opAllowlist`, identical to the signup shapes.
 */
function checkUpdateL2Address(calls: readonly InnerCall[], registry: Address): string | null {
  if (calls.length !== 1) return "updateUserL2Address op must be a single call"
  const call = calls[0]
  if (call.value !== 0n) return "sponsored call must carry zero value"
  if (getAddress(call.target) !== getAddress(registry))
    return "updateUserL2Address target is not the Registry"
  try {
    const decoded = decodeFunctionData({ abi: AccountRegistryAbi, data: call.data })
    if (decoded.functionName !== "updateUserL2Address") return "call is not updateUserL2Address"
  } catch {
    return "updateUserL2Address calldata is not decodable"
  }
  return null
}

export function opAllowlist(
  userOp: PackedUserOperation,
  config: OpAllowlistConfig,
): OpAllowlistResult {
  // 1. The outer call must be execute(EXECUTE_BATCH_MODE, executionData).
  let mode: Hex
  let executionData: Hex
  try {
    const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: userOp.callData })
    if (decoded.functionName !== "execute")
      return reject(`callData is not execute (${decoded.functionName})`)
    ;[mode, executionData] = decoded.args as [Hex, Hex]
  } catch {
    return reject("callData is not a decodable execute(mode, executionData) call")
  }
  if (mode.toLowerCase() !== EXECUTE_BATCH_MODE.toLowerCase()) {
    return reject("execute mode is not the ERC-7821 single-batch mode")
  }
  // 2. Decode the inner call batch (at least one call; each shape bounds its own
  //    count below).
  let calls: readonly InnerCall[]
  try {
    ;[calls] = decodeAbiParameters(
      parseAbiParameters("(address target,uint256 value,bytes data)[]"),
      executionData,
    ) as [readonly InnerCall[]]
  } catch {
    return reject("executionData is not a decodable call batch")
  }
  if (calls.length < 1) return reject("batch must hold at least one call")

  // Dispatch on call 0's selector: a userSignup-led batch (four signup shapes,
  // ledgers a nameHash) or a single-call updateUserL2Address (post-migration L2
  // address refresh, no nameHash). Both then share the gas + paymaster caps.
  const firstSelector = selectorOf(calls[0].data)
  let nameHash: Hex | null
  let domainDeadline: bigint | null
  if (firstSelector === USER_SIGNUP_SELECTOR) {
    // Only a signup may batch its own account creation, and only ever through our own factory's
    // deploy(bootstrap). It is the one shape whose account does not exist yet, and the one the
    // sponsorship ledger + per-device quota bound; on an unledgered shape an initCode would let an
    // attested device have the paymaster fund unbounded deployments whose execution then reverts.
    if (size(userOp.initCode) !== 0) {
      const bad = checkInitCode(userOp.initCode, config.factory)
      if (bad) return reject(bad)
    }
    const result = checkSignupBatch(calls, config.registry, userOp.sender)
    if (!result.ok) return result
    nameHash = result.nameHash
    domainDeadline = result.domainDeadline
  } else if (firstSelector === UPDATE_L2_ADDRESS_SELECTOR) {
    if (size(userOp.initCode) !== 0) return reject("initCode is allowed only on a userSignup batch")
    const reason = checkUpdateL2Address(calls, config.registry)
    if (reason) return reject(reason)
    nameHash = null
    domainDeadline = null
  } else {
    return reject("first call is neither userSignup nor updateUserL2Address")
  }

  // 3. Cap every client-controlled packed gas field.
  const verificationGasLimit = BigInt(slice(userOp.accountGasLimits, 0, 16))
  const callGasLimit = BigInt(slice(userOp.accountGasLimits, 16, 32))
  const maxPriorityFeePerGas = BigInt(slice(userOp.gasFees, 0, 16))
  const maxFeePerGas = BigInt(slice(userOp.gasFees, 16, 32))
  const { gasCaps } = config
  if (verificationGasLimit > gasCaps.maxVerificationGasLimit)
    return reject("verificationGasLimit over cap")
  if (callGasLimit > gasCaps.maxCallGasLimit) return reject("callGasLimit over cap")
  if (userOp.preVerificationGas > gasCaps.maxPreVerificationGas)
    return reject("preVerificationGas over cap")
  if (maxFeePerGas > gasCaps.maxFeePerGas) return reject("maxFeePerGas over cap")
  if (maxPriorityFeePerGas > gasCaps.maxPriorityFeePerGas)
    return reject("maxPriorityFeePerGas over cap")

  // 4. The op is always sponsored by OUR paymaster — at sign the server stub sets it,
  //    at relay the full sponsored data carries it. Require the exact shape so a short
  //    slice can't skip the cap check and a wrong-paymaster slice can't be relayed:
  //    a 20-byte address + two 16-byte gas fields, the address equal to ours, gas
  //    under the server ceilings.
  if (size(userOp.paymasterAndData) < 52) return reject("paymasterAndData is missing or too short")
  if (getAddress(slice(userOp.paymasterAndData, 0, 20)) !== getAddress(config.paymaster)) {
    return reject("paymasterAndData names a different paymaster")
  }
  const pmVerificationGas = BigInt(slice(userOp.paymasterAndData, 20, 36))
  const pmPostOpGas = BigInt(slice(userOp.paymasterAndData, 36, 52))
  if (pmVerificationGas > config.paymasterVerificationGasLimit)
    return reject("paymaster verificationGasLimit over cap")
  if (pmPostOpGas > config.paymasterPostOpGasLimit)
    return reject("paymaster postOpGasLimit over cap")

  return { ok: true, nameHash, domainDeadline }
}
