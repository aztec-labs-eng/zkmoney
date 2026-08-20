// Builds the Noir witness for a single-category eligibility proof. Everything except the category
// and the Merkle path is derived from the wallet signature over SIGN_MESSAGE: the EIP-191 message
// hash, the recovered secp256k1 public key, the ETH address it implies, and the canonical 64-byte
// signature. The path comes from the downloaded tree (EligibilityChecker), never a server lookup.

import { hashMessage, hexToBytes, recoverAddress, recoverPublicKey, toHex, type Hex } from "viem"
import type { InputMap } from "@noir-lang/noir_js"
import { SIGN_MESSAGE, type EligibleAddressCategoryId } from "../constants"
import type { EligibilityChecker } from "../local-check"
import { addressToField } from "../imt"
import { normalizeSignature } from "./signature"

/** The address that signed SIGN_MESSAGE (the address the proof will be for). */
export async function recoverSignerAddress(signature: Hex): Promise<string> {
  return recoverAddress({ hash: hashMessage(SIGN_MESSAGE), signature })
}

export async function buildEligibilityInputs({
  signature,
  category,
  checker,
}: {
  signature: Hex
  category: EligibleAddressCategoryId
  checker: EligibilityChecker
}): Promise<{ inputs: InputMap; merkleRoot: Hex; address: string }> {
  const messageHash = hashMessage(SIGN_MESSAGE)
  const address = await recoverAddress({ hash: messageHash, signature })
  const path = checker.merklePath(address, category)
  if (!path) {
    throw new Error(`address is not eligible for category ${category}`)
  }
  // Uncompressed public key: 0x04 || X(32) || Y(32).
  const pubKey = hexToBytes(await recoverPublicKey({ hash: messageHash, signature }))

  return {
    merkleRoot: path.root,
    address,
    inputs: {
      merkle_root: path.root,
      category: category.toString(),
      address: toHex(addressToField(address), { size: 32 }),
      signature: Array.from(hexToBytes(normalizeSignature(signature))),
      pub_key_x: Array.from(pubKey.slice(1, 33)),
      pub_key_y: Array.from(pubKey.slice(33, 65)),
      message_hash: Array.from(hexToBytes(messageHash)),
      merkle_path: path.siblings,
      merkle_index_bits: path.pathIndices.map((bit) => bit === 1),
    },
  }
}
