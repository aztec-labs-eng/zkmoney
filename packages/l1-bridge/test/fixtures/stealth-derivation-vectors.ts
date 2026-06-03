/**
 * Golden vector for the stealth-deposit derivation chain.
 *
 * Shared by both parity suites:
 *   - `packages/l1-bridge/test/stealth-derivation-parity.test.ts` (Node / upstream
 *     `@aztec/foundation`) — pins the canonical bytes.
 *   - `packages/mobile/obsidion/l1-bridge-mobile/test/stealth-derivation-parity.test.ts`
 *     (mobile foundation fork) — proves the mobile runtime derives byte-identical
 *     output. This is the load-bearing assumption of the whole feature: nothing on
 *     this chain is JSI/native (it is pure secp256k1/keccak/sha256/BIP-32/Fr math),
 *     so the only divergence surface is the foundation fork's `Fr` + `sha256ToField`.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠️  PROVISIONAL BYTES — these `expected` values were generated against the oxide
 *     version vendored on the `ch/clientStealthGeneration` branch (an alpha-derived
 *     checkout whose `@oxide/oxide-lib` differs from the version the feature will
 *     ship against). `recipientHash`, `salt`, and `depositAddress` route through
 *     `@oxide/oxide-lib`'s `computeStealthRecipientHash`, so they are oxide-version
 *     specific and MUST be regenerated once on the target oxide:
 *
 *       cd packages/l1-bridge
 *       node scripts/build-oxide-tee.mjs
 *       npx tsx scripts/gen-stealth-parity-vector.mjs
 *
 *     and paste the JSON output below. The cross-impl PARITY assertion (mobile ==
 *     Node) is oxide-version-independent and stays valid regardless; only the
 *     pinned absolute bytes are provisional.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export interface StealthDerivationVector {
  /** Fixed inputs to the derivation chain. */
  inputs: {
    /** Aztec secret key the user's stealth/refund keys derive from. */
    secretKey: `0x${string}`
    /** Recipient L2 (Aztec) address. */
    l2Address: `0x${string}`
    /** Address nonce — ODD here (the client / owner partition). */
    nonce: string
    /** L1 chain id (enters derivation only via the BIP-32 coinType). */
    chainId: string
    /** CREATE2 factory address. */
    factory: `0x${string}`
    /** ERC20 token address bound into the salt + constructor. */
    token: `0x${string}`
    /** L1 portal address. */
    portal: `0x${string}`
    /** Compressed spending public key (pinned so the mobile suite need not re-derive). */
    spendingPublicKey: `0x${string}`
    /** Viewing private key (hex). */
    viewingPrivateKey: `0x${string}`
    /** Serialized HD viewing-key node (xpriv) used for deterministic ephemeral keys. */
    viewingKeyNodeXpriv: string
    /** Compressed refund base public key. */
    refundBasePublicKey: `0x${string}`
  }
  /** Expected outputs of the full chain — assert byte-for-byte in both suites. */
  expected: {
    ephemeralPrivateKey: `0x${string}`
    ephemeralPublicKey: `0x${string}`
    sharedSecret: `0x${string}`
    stealthTag: `0x${string}`
    recipientHash: `0x${string}`
    refundAddress: `0x${string}`
    salt: `0x${string}`
    depositAddress: `0x${string}`
  }
}

export const STEALTH_DERIVATION_VECTOR: StealthDerivationVector = {
  inputs: {
    secretKey: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    l2Address: "0x1111111111111111111111111111111111111111111111111111111111111111",
    nonce: "1",
    chainId: "11155111",
    factory: "0x000000000000000000000000000000000000FaC7",
    token: "0x0000000000000000000000000000000000000aBc",
    portal: "0x0000000000000000000000000000000000000deF",
    spendingPublicKey: "0x026e5683743a89e30517c6491402f4dd2412cd7f76a1a4b5b4bc6e61be51be3c0f",
    viewingPrivateKey: "0x6376fe0bbf1162d371d95b84116598ae04658835386a6d83871d36afdb4a9d92",
    viewingKeyNodeXpriv:
      "xprv9xeJKDSooKHNDGJ4f7etH8uxk5XpxTXqAsCqnimFh8MFB6XQBaG5aU7QJFqJ64qukB1y8FKwpFnAdRhFkmZAbgrx8wXwXuf4jiBtzKpzY6U",
    refundBasePublicKey: "0x02f9003c59f81aae51eddef9fee6c008011b1daa2f464f2aa18f659b48468064b2",
  },
  expected: {
    ephemeralPrivateKey: "0x9f53134437223fe557300e1ce4e411af2aad219a493a5b0589ffa0a808c98037",
    ephemeralPublicKey: "0x0263cbc23a53c4a4394c3fb43cfce563e5ae988118da7e303526b24033b26eb471",
    sharedSecret: "0x60918c108ee053875340b24df06b59fa671fbec0e9684556aa526b85490ca098",
    stealthTag: "0x00ed3dd17f26c3e26ad4f2cbff1a2e694822dcf099475b4b07a16212507b20e1",
    recipientHash: "0x008e2607e3a3b56592bc5a42ab96eb236cd4e5b3f18b833073ec179773b24c53",
    refundAddress: "0x98804980cda16C8B49A0d6AEaCdf88657C5b3652",
    salt: "0xe72ee5d5e77378bb1fa4be9181ac34480c1214826aee1ee5b4635291a069d932",
    depositAddress: "0x0d56c869C9Cb3Ce99b22ab99a1414460d312E9D7",
  },
}
