import { Address } from "viem/accounts";
import type { Fr } from "@aztec/aztec.js/fields";
import { Hex } from "viem";
/**
 * Derive a BIP-39 mnemonic from an Aztec secret key
 * This creates a deterministic mapping from L2 secret to L1 mnemonic
 *
 * @param secretKey The Aztec secret key
 * @returns BIP-39 mnemonic (24 words)
 */
export declare function deriveMnemonicFromSecretKey(secretKey: Fr): string;
/**
 * Derive an L1 private key from a mnemonic and index
 *
 * @param mnemonic The BIP-39 mnemonic
 * @param index The derivation index (0, 1, 2, ...)
 * @returns The private key as a hex string (with 0x prefix)
 */
export declare function deriveL1PrivateKey(mnemonic: string, index: number): Hex;
/**
 * Derive an L1 address from a mnemonic and index
 *
 * @param mnemonic The BIP-39 mnemonic
 * @param index The derivation index (0, 1, 2, ...)
 * @returns The address as an Ethereum address
 */
export declare function deriveL1Address(mnemonic: string, index: number): Address;
//# sourceMappingURL=derivation.d.ts.map