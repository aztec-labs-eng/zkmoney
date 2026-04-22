import { describe, expect, it } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import { HDKey } from "@scure/bip32";
import { sha256 } from "@noble/hashes/sha2";
import { validateSpendingPublicKey, validateViewingKeyNodeXpriv, computeRegistrationMessageHash, verifyRegistrationSignature, signRegistration, } from "../../src/utils/register.js";
import { bigIntToBytes32 } from "../../../../l1-bridge/src/utils.js";
// ── Test fixtures ──────────────────────────────────────────────────────────────
// Generate a deterministic keypair for testing
const TEST_PRIVATE_KEY_HEX = "a]b]c]d]e]f]0]1]2]3]4]5]6]7]8]9]0]a]b]c]d]e]f]0]1]2]3]4]5]6]7]8".replace(/]/g, "");
const TEST_PRIVATE_KEY = BigInt(`0x${TEST_PRIVATE_KEY_HEX}`);
const TEST_PUBLIC_KEY = `0x${bytesToHex(secp256k1.getPublicKey(TEST_PRIVATE_KEY, true))}`;
// A valid xpriv from a deterministic seed
const TEST_SEED = new Uint8Array(32).fill(0x42);
const TEST_XPRIV = HDKey.fromMasterSeed(TEST_SEED).derive("m/5564'/0'").privateExtendedKey;
// ── Tests ──────────────────────────────────────────────────────────────────────
describe("validateSpendingPublicKey", () => {
    it("accepts a valid compressed public key with 0x prefix", () => {
        expect(validateSpendingPublicKey(TEST_PUBLIC_KEY)).toEqual({ valid: true });
    });
    it("accepts a valid compressed public key without 0x prefix", () => {
        expect(validateSpendingPublicKey(TEST_PUBLIC_KEY.slice(2))).toEqual({ valid: true });
    });
    it("rejects wrong length", () => {
        const result = validateSpendingPublicKey("0x02abcd");
        expect(result).toEqual({ valid: false, error: expect.stringContaining("33 bytes") });
    });
    it("rejects uncompressed public key prefix (04)", () => {
        // Valid length but wrong prefix
        const fake = "04" + "aa".repeat(32);
        const result = validateSpendingPublicKey(fake);
        expect(result).toEqual({ valid: false, error: expect.stringContaining("02 or 03") });
    });
    it("rejects invalid curve point", () => {
        // Correct prefix and length but not on curve
        const fake = "02" + "ff".repeat(32);
        const result = validateSpendingPublicKey(fake);
        expect(result).toEqual({
            valid: false,
            error: expect.stringContaining("valid secp256k1 point"),
        });
    });
});
describe("validateViewingKeyNodeXpriv", () => {
    it("accepts a valid xpriv", () => {
        expect(validateViewingKeyNodeXpriv(TEST_XPRIV)).toEqual({ valid: true });
    });
    it("rejects garbage string", () => {
        const result = validateViewingKeyNodeXpriv("not-a-valid-xpriv");
        expect(result).toEqual({ valid: false, error: expect.stringContaining("extended private key") });
    });
    it("rejects empty string", () => {
        const result = validateViewingKeyNodeXpriv("");
        expect(result).toEqual({ valid: false, error: expect.stringContaining("extended private key") });
    });
});
describe("computeRegistrationMessageHash", () => {
    it("is deterministic", () => {
        const h1 = computeRegistrationMessageHash("alice", TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        const h2 = computeRegistrationMessageHash("alice", TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        expect(bytesToHex(h1)).toBe(bytesToHex(h2));
    });
    it("changes with different username", () => {
        const h1 = computeRegistrationMessageHash("alice", TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        const h2 = computeRegistrationMessageHash("bob", TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        expect(bytesToHex(h1)).not.toBe(bytesToHex(h2));
    });
    it("changes with different l2Address", () => {
        const h1 = computeRegistrationMessageHash("alice", TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        const h2 = computeRegistrationMessageHash("alice", TEST_PUBLIC_KEY, "0xdef", TEST_XPRIV);
        expect(bytesToHex(h1)).not.toBe(bytesToHex(h2));
    });
    it("matches manual sha256 computation", () => {
        const username = "alice";
        const preimage = new TextEncoder().encode(`OBSIDION_ENS_REGISTER:${username}${TEST_PUBLIC_KEY}${"0xabc"}${TEST_XPRIV}`);
        const expected = sha256(preimage);
        const actual = computeRegistrationMessageHash(username, TEST_PUBLIC_KEY, "0xabc", TEST_XPRIV);
        expect(bytesToHex(actual)).toBe(bytesToHex(expected));
    });
});
describe("verifyRegistrationSignature", () => {
    const username = "alice";
    const l2Address = "0x" + "ab".repeat(20);
    it("accepts a valid signature", () => {
        const sig = signRegistration(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV, bigIntToBytes32(TEST_PRIVATE_KEY));
        const hash = computeRegistrationMessageHash(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV);
        const result = verifyRegistrationSignature(sig, hash, TEST_PUBLIC_KEY);
        expect(result).toEqual({ valid: true });
    });
    it("rejects a signature from a different key", () => {
        // Sign with a different key, then verify against the *claimed* public key (TEST_PUBLIC_KEY).
        // The recovered key will be otherPub, which won't match TEST_PUBLIC_KEY.
        const otherPriv = BigInt("0x" + "11".repeat(32));
        const sig = signRegistration(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV, bigIntToBytes32(otherPriv));
        const hash = computeRegistrationMessageHash(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV);
        const result = verifyRegistrationSignature(sig, hash, TEST_PUBLIC_KEY);
        expect(result).toEqual({ valid: false, error: "Signature does not match spending public key" });
    });
    it("rejects a signature over a different message", () => {
        const sig = signRegistration(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV, bigIntToBytes32(TEST_PRIVATE_KEY));
        // Hash with different username
        const wrongHash = computeRegistrationMessageHash("bob", TEST_PUBLIC_KEY, l2Address, TEST_XPRIV);
        const result = verifyRegistrationSignature(sig, wrongHash, TEST_PUBLIC_KEY);
        expect(result).toEqual({ valid: false, error: "Signature does not match spending public key" });
    });
    it("rejects wrong-length signature", () => {
        const hash = computeRegistrationMessageHash(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV);
        const result = verifyRegistrationSignature("0xaabbcc", hash, TEST_PUBLIC_KEY);
        expect(result).toEqual({ valid: false, error: expect.stringContaining("65 bytes") });
    });
    it("works without 0x prefix on signature", () => {
        const sig = signRegistration(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV, bigIntToBytes32(TEST_PRIVATE_KEY));
        const hash = computeRegistrationMessageHash(username, TEST_PUBLIC_KEY, l2Address, TEST_XPRIV);
        const result = verifyRegistrationSignature(sig.slice(2), hash, TEST_PUBLIC_KEY);
        expect(result).toEqual({ valid: true });
    });
});
//# sourceMappingURL=register.test.js.map