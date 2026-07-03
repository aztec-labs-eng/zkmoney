/**
 * Tier-A op allowlist (plan §4.3) — a neutral module shared by the paymaster
 * `sponsor` (sign-time) and the bundler `bundle` (relay-time) so the two call
 * sites can never drift. It is the security core: it bounds *what op* the
 * paymaster will pay for and *at what gas*.
 *
 * A sponsorable op is an ERC-7821 batch (`execute(mode, executionData)`) in one
 * of exactly two shapes:
 *   1. `[userSignup]` — a lone `Registry.userSignup`, and
 *   2. `[userSignup, addAuthKey]` — `userSignup` followed by an `addAuthKey` on
 *      the sender account itself with empty metadata.
 * The second shape lets a k1-bootstrapped account claim its name and install its
 * first r1 key in one sponsored op (popup-free onboarding). Call 0 is always the
 * name claim (its `name_hash` is ledgered), so a swapped or duplicated
 * `userSignup`, a wrong-target/selector second call, a non-empty `addAuthKey`
 * metadata (which would be an arbitrary sponsored storage write), extra calls,
 * and empty / smuggled / mixed batches are all rejected.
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
import { OxideAccountAbi, RegistryAbi, type PackedUserOperation } from "@oxide/l1-contracts"
import type { GasCaps } from "../config.js"

export interface OpAllowlistConfig {
  registry: Address
  /** The OxidePaymaster this service signs for; a relayed op must name exactly it. */
  paymaster: Address
  gasCaps: GasCaps
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint
}

export type OpAllowlistResult =
  | { ok: true; nameHash: Hex | null }
  | { ok: false; reason: string }

// ERC-7821 single-batch mode (CALLTYPE_BATCH, EXECTYPE_DEFAULT, no opData) —
// module-private in the pin (account.ts), redefined here for the decode check.
const EXECUTE_BATCH_MODE = pad("0x01", { size: 32, dir: "right" })

const sel = (abi: readonly unknown[], name: string): Hex =>
  toFunctionSelector(getAbiItem({ abi, name } as any) as AbiFunction)

const USER_SIGNUP_SELECTOR = sel(RegistryAbi, "userSignup")
const ADD_AUTH_KEY_SELECTOR = sel(OxideAccountAbi, "addAuthKey")

const reject = (reason: string): OpAllowlistResult => ({ ok: false, reason })

export function opAllowlist(userOp: PackedUserOperation, config: OpAllowlistConfig): OpAllowlistResult {
  // 1. The outer call must be execute(EXECUTE_BATCH_MODE, executionData).
  let mode: Hex
  let executionData: Hex
  try {
    const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: userOp.callData })
    if (decoded.functionName !== "execute") return reject(`callData is not execute (${decoded.functionName})`)
    ;[mode, executionData] = decoded.args as [Hex, Hex]
  } catch {
    return reject("callData is not a decodable execute(mode, executionData) call")
  }
  if (mode.toLowerCase() !== EXECUTE_BATCH_MODE.toLowerCase()) {
    return reject("execute mode is not the ERC-7821 single-batch mode")
  }
  // A sponsored op never deploys — the account is bootstrapped before signup.
  if (size(userOp.initCode) !== 0) return reject("initCode must be empty")

  // 2. One or two inner calls: userSignup on the Registry, optionally followed
  //    by addAuthKey on the sender.
  let calls: readonly { target: Address; value: bigint; data: Hex }[]
  try {
    ;[calls] = decodeAbiParameters(
      parseAbiParameters("(address target,uint256 value,bytes data)[]"),
      executionData,
    ) as [readonly { target: Address; value: bigint; data: Hex }[]]
  } catch {
    return reject("executionData is not a decodable call batch")
  }
  if (calls.length < 1 || calls.length > 2) {
    return reject(`batch must hold one or two calls (got ${calls.length})`)
  }

  // Call 0: userSignup on the Registry. Its nameHash is the one this service ledgers.
  const signupCall = calls[0]
  if (signupCall.value !== 0n) return reject("sponsored call must carry zero value")
  const signupSelector = size(signupCall.data) >= 4 ? slice(signupCall.data, 0, 4) : "0x"

  let nameHash: Hex | null = null
  if (getAddress(signupCall.target) !== getAddress(config.registry)) {
    return reject("userSignup target is not the Registry")
  }
  if (signupSelector !== USER_SIGNUP_SELECTOR) return reject("inner selector is not userSignup")
  try {
    const inner = decodeFunctionData({ abi: RegistryAbi, data: signupCall.data })
    const user = inner.args[0] as { nameHash: Hex }
    nameHash = user.nameHash
  } catch {
    return reject("userSignup calldata is not decodable")
  }

  // Call 1 (optional): addAuthKey on the sender account, empty metadata. The
  // metadata bound is load-bearing — addAuthKey stores it verbatim, so without
  // it the second shape would smuggle an arbitrary sponsored storage write.
  if (calls.length === 2) {
    const keyCall = calls[1]
    if (keyCall.value !== 0n) return reject("addAuthKey call must carry zero value")
    if (getAddress(keyCall.target) !== getAddress(userOp.sender)) {
      return reject("addAuthKey target is not the sender account")
    }
    const keySelector = size(keyCall.data) >= 4 ? slice(keyCall.data, 0, 4) : "0x"
    if (keySelector !== ADD_AUTH_KEY_SELECTOR) return reject("second call selector is not addAuthKey")
    try {
      const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: keyCall.data })
      if (decoded.functionName !== "addAuthKey") return reject("second call is not addAuthKey")
      const metadata = decoded.args[1] as Hex
      if (size(metadata) !== 0) return reject("addAuthKey metadata must be empty")
    } catch {
      return reject("addAuthKey calldata is not decodable")
    }
  }

  // 3. Cap every client-controlled packed gas field.
  const verificationGasLimit = BigInt(slice(userOp.accountGasLimits, 0, 16))
  const callGasLimit = BigInt(slice(userOp.accountGasLimits, 16, 32))
  const maxPriorityFeePerGas = BigInt(slice(userOp.gasFees, 0, 16))
  const maxFeePerGas = BigInt(slice(userOp.gasFees, 16, 32))
  const { gasCaps } = config
  if (verificationGasLimit > gasCaps.maxVerificationGasLimit) return reject("verificationGasLimit over cap")
  if (callGasLimit > gasCaps.maxCallGasLimit) return reject("callGasLimit over cap")
  if (userOp.preVerificationGas > gasCaps.maxPreVerificationGas) return reject("preVerificationGas over cap")
  if (maxFeePerGas > gasCaps.maxFeePerGas) return reject("maxFeePerGas over cap")
  if (maxPriorityFeePerGas > gasCaps.maxPriorityFeePerGas) return reject("maxPriorityFeePerGas over cap")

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
  if (pmVerificationGas > config.paymasterVerificationGasLimit) return reject("paymaster verificationGasLimit over cap")
  if (pmPostOpGas > config.paymasterPostOpGasLimit) return reject("paymaster postOpGasLimit over cap")

  return { ok: true, nameHash }
}
