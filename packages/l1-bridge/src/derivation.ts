import { bytesToHex } from "@noble/hashes/utils"
import { HDKey } from "@scure/bip32"
import { mnemonicToSeedSync, entropyToMnemonic } from "@scure/bip39"
import { wordlist } from "@scure/bip39/wordlists/english"
import { privateKeyToAccount } from "viem/accounts"
import type { Fr } from "@aztec/aztec.js/fields"

import { L1_DERIVATION_PATH_PREFIX } from "./constants.js"
import { sha256 } from "@aztec/foundation/crypto/sha256"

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
export function deriveL1PrivateKey(mnemonic: string, index: number): `0x${string}` {
  const seed = mnemonicToSeedSync(mnemonic)
  const hdKey = HDKey.fromMasterSeed(seed)
  const derivedKey = hdKey.derive(`${L1_DERIVATION_PATH_PREFIX}${index}`)

  if (!derivedKey.privateKey) {
    throw new Error("Failed to derive private key")
  }

  return `0x${bytesToHex(derivedKey.privateKey)}` as `0x${string}`
}

/**
 * Derive an L1 address from a mnemonic and index
 *
 * @param mnemonic The BIP-39 mnemonic
 * @param index The derivation index (0, 1, 2, ...)
 * @returns The address as a hex string (with 0x prefix)
 */
export function deriveL1Address(mnemonic: string, index: number): `0x${string}` {
  const privateKey = deriveL1PrivateKey(mnemonic, index)
  const account = privateKeyToAccount(privateKey)
  return account.address
}

/**
 * Derive multiple L1 accounts from a secret key
 *
 * @param secretKey The Aztec secret key
 * @param count Number of accounts to derive
 * @returns Array of { privateKey, address, index }
 */
export function deriveL1Accounts(
  secretKey: Fr,
  count: number,
): Array<{ privateKey: `0x${string}`; address: `0x${string}`; index: number }> {
  const mnemonic = deriveMnemonicFromSecretKey(secretKey)
  const accounts: Array<{ privateKey: `0x${string}`; address: `0x${string}`; index: number }> = []

  for (let i = 0; i < count; i++) {
    const privateKey = deriveL1PrivateKey(mnemonic, i)
    const account = privateKeyToAccount(privateKey)
    accounts.push({
      privateKey,
      address: account.address,
      index: i,
    })
  }

  return accounts
}
