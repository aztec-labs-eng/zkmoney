import { bytesToHex } from "@noble/hashes/utils"
import { HDKey } from "@scure/bip32"
import { mnemonicToSeedSync, entropyToMnemonic } from "@scure/bip39"
import { wordlist } from "@scure/bip39/wordlists/english"
import { Address, privateKeyToAccount } from "viem/accounts"
import type { Fr } from "@aztec/aztec.js/fields"

import { L1_DERIVATION_PATH_PREFIX } from "./constants.js"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { Hex } from "viem"

/**
 * Derive a BIP-39 mnemonic from an Aztec secret key
 * This creates a deterministic mapping from L2 secret to L1 mnemonic
 *
 * @param secretKey The Aztec secret key
 * @returns BIP-39 mnemonic (24 words)
 */
export function deriveMnemonicFromSecretKey(secretKey: Fr): string {
  // Hash the secret key to get 32 bytes of entropy
  const secretBytes = secretKey.toBuffer()
  const entropy = sha256(
    Buffer.from(
      new Uint8Array([...new TextEncoder().encode("OBSIDION_L1_DERIVATION:"), ...secretBytes]),
    ),
  )

  // Convert to mnemonic (24 words from 32 bytes)
  return entropyToMnemonic(entropy, wordlist)
}

/**
 * Derive an L1 private key from a mnemonic and index
 *
 * @param mnemonic The BIP-39 mnemonic
 * @param index The derivation index (0, 1, 2, ...)
 * @returns The private key as a hex string (with 0x prefix)
 */
export function deriveL1PrivateKey(mnemonic: string, index: number): Hex {
  const seed = mnemonicToSeedSync(mnemonic)
  const hdKey = HDKey.fromMasterSeed(seed)
  const derivedKey = hdKey.derive(`${L1_DERIVATION_PATH_PREFIX}${index}`)

  if (!derivedKey.privateKey) {
    throw new Error("Failed to derive private key")
  }

  return `0x${bytesToHex(derivedKey.privateKey)}`
}

/**
 * Derive an L1 address from a mnemonic and index
 *
 * @param mnemonic The BIP-39 mnemonic
 * @param index The derivation index (0, 1, 2, ...)
 * @returns The address as an Ethereum address
 */
export function deriveL1Address(mnemonic: string, index: number): Address {
  const privateKey = deriveL1PrivateKey(mnemonic, index)
  const account = privateKeyToAccount(privateKey)
  return account.address
}
