/**
 * Wire shape for an ERC-4337 v0.8 PackedUserOperation. Clients send the two big
 * integers (nonce, preVerificationGas) as decimal strings since JSON has no
 * bigint; the service works in bigint. Shared by the paymaster (sponsor) and
 * bundler (bundle / enroll-backup) routers so the boundary is defined once.
 */

import { z } from "zod"
import type { Hex } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

const HEX = /^0x[0-9a-fA-F]*$/
const BYTES32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const UINT = /^\d+$/

export const UserOpSchema = z.object({
  sender: z.string().regex(ADDRESS, "sender must be a 0x 20-byte address"),
  nonce: z.string().regex(UINT, "nonce must be a decimal string"),
  initCode: z.string().regex(HEX, "initCode must be hex"),
  callData: z.string().regex(HEX, "callData must be hex"),
  accountGasLimits: z.string().regex(BYTES32, "accountGasLimits must be 0x 32-byte hex"),
  preVerificationGas: z.string().regex(UINT, "preVerificationGas must be a decimal string"),
  gasFees: z.string().regex(BYTES32, "gasFees must be 0x 32-byte hex"),
  paymasterAndData: z.string().regex(HEX, "paymasterAndData must be hex"),
  signature: z.string().regex(HEX, "signature must be hex"),
})

export type UserOpInput = z.infer<typeof UserOpSchema>

export function toPackedUserOp(u: UserOpInput): PackedUserOperation {
  return {
    sender: u.sender as Hex,
    nonce: BigInt(u.nonce),
    initCode: u.initCode as Hex,
    callData: u.callData as Hex,
    accountGasLimits: u.accountGasLimits as Hex,
    preVerificationGas: BigInt(u.preVerificationGas),
    gasFees: u.gasFees as Hex,
    paymasterAndData: u.paymasterAndData as Hex,
    signature: u.signature as Hex,
  }
}

/** Serialize a UserOp back over JSON (bigint nonce/preVerificationGas -> strings). */
export function serializeUserOp(op: PackedUserOperation): UserOpInput {
  return {
    sender: op.sender,
    nonce: op.nonce.toString(),
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: op.preVerificationGas.toString(),
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  }
}
