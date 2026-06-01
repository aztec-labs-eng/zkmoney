/**
 * One-shot generator for the stealth-derivation parity vector.
 *
 * Runs the canonical (Node / upstream `@aztec/foundation`) derivation chain over
 * fixed inputs and prints every intermediate + final value. The output is pasted
 * into `test/fixtures/stealth-derivation-vectors.ts` as the golden vector that
 * both the Node suite and the mobile-fork suite assert against.
 *
 * Run (from packages/l1-bridge):
 *   node scripts/build-oxide-tee.mjs            # build the oxide-tee prebuild dep
 *   npx tsx scripts/gen-stealth-parity-vector.mjs
 *
 * Runs against `src/` via tsx so it does not depend on a clean `dist/` build
 * (which currently fails on unrelated oxide-version typecheck errors).
 */
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  generateStealthDeposit,
  generateDeterministicEphemeralKey,
  generateDeterministicRefundAddress,
  computeSalt,
  computeDepositAddress,
  StealthDepositBytecode,
} from "../src/index.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { getAddress } from "viem"

// --- Fixed inputs (arbitrary but deterministic) ---------------------------
const SECRET_KEY =
  "0x00000000000000000000000000000000000000000000000000000000deadbeef"
const L2_ADDRESS =
  "0x1111111111111111111111111111111111111111111111111111111111111111"
const NONCE = 1n // odd → the client (owner) partition
const CHAIN_ID = 11155111n // Sepolia
const factory = getAddress("0x000000000000000000000000000000000000fac7")
const token = getAddress("0x0000000000000000000000000000000000000abc")
const portal = getAddress("0x0000000000000000000000000000000000000def")

// --- Derive the user's keys from the fixed secret -------------------------
const stealthKeys = deriveStealthKeys(SECRET_KEY)
const refundKeys = deriveRefundBaseKeys(SECRET_KEY)
const viewingKeyNode = extractViewingKeyNode(stealthKeys.viewingPrivateKey)
const viewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey

// --- Run the chain --------------------------------------------------------
const ephemeralPrivateKey = generateDeterministicEphemeralKey(viewingKeyNode, NONCE, CHAIN_ID)

const stealthParams = generateStealthDeposit(
  stealthKeys.spendingPublicKey,
  AztecAddress.fromString(L2_ADDRESS),
  NONCE,
  portal,
  CHAIN_ID,
  viewingKeyNode,
)

const refundAddress = generateDeterministicRefundAddress(refundKeys.refundBasePublicKey, NONCE)
const salt = computeSalt(stealthParams.recipientHash, refundAddress, token)
const depositAddress = computeDepositAddress(
  factory,
  salt,
  stealthParams.recipientHash,
  refundAddress,
  token,
  portal,
  StealthDepositBytecode,
)

console.log(
  JSON.stringify(
    {
      inputs: {
        secretKey: SECRET_KEY,
        l2Address: L2_ADDRESS,
        nonce: NONCE.toString(),
        chainId: CHAIN_ID.toString(),
        factory,
        token,
        portal,
        // Derived-but-fixed (the user's persistent keys) — pinned so the mobile
        // suite uses identical inputs without re-deriving from the secret.
        spendingPublicKey: stealthKeys.spendingPublicKey,
        viewingPrivateKey: `0x${stealthKeys.viewingPrivateKey.toString(16)}`,
        viewingKeyNodeXpriv,
        refundBasePublicKey: refundKeys.refundBasePublicKey,
      },
      expected: {
        ephemeralPrivateKey: `0x${ephemeralPrivateKey.toString(16)}`,
        ephemeralPublicKey: stealthParams.ephemeralPublicKey,
        sharedSecret: `0x${stealthParams.sharedSecret.toString(16)}`,
        stealthTag: stealthParams.stealthTag,
        recipientHash: stealthParams.recipientHash,
        refundAddress,
        salt,
        depositAddress,
      },
    },
    null,
    2,
  ),
)
