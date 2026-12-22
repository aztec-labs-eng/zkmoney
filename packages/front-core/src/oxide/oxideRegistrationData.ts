import { type Hex, encodeAbiParameters, keccak256 } from "viem"
import {
  encodeRegistrationIntentData,
  encodeRegistrationRecord,
} from "@obsidion/l1-contracts/intent.js"
import type { RegistrationIntent, UserRecord } from "@obsidion/core/types"

export function encodeUserRecord(owner: Hex, nameHash: Hex, record: UserRecord): Hex {
  return encodeRegistrationRecord(owner, nameHash, record)
}

export function encodeRegistrationData(intent: RegistrationIntent): Hex {
  return encodeRegistrationIntentData(intent)
}

export function registrationCommitment(intent: RegistrationIntent): Hex {
  return keccak256(encodeRegistrationData(intent))
}

export function consentDigest(
  recordData: Hex,
  chainId: number | bigint,
  accountMetadataRegistry: Hex,
  sipa: Hex,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes" }, { type: "uint256" }, { type: "address" }, { type: "address" }],
      [recordData, BigInt(chainId), accountMetadataRegistry, sipa],
    ),
  )
}
