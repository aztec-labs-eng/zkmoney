# eligibility

Noir circuit for privately proving launch-campaign eligibility. A single Poseidon2 Merkle tree (built by `scripts/generate-eligible-address-tree.ts`, constants mirrored from `lib/eligibility/constants.ts`) commits every eligible pair as a leaf `H(category, address)`, where category 1 is a past zk.money user and 2 an Aztec token sale participant.

One proof covers one (category, address). `category` and `merkle_root` are public; `address`, `signature`, `pub_key`, `message_hash`, and the Merkle path are private. The circuit pins `message_hash` to the EIP-191 digest of the campaign message (`EXPECTED_MESSAGE_HASH`, baked from `SIGN_MESSAGE`), verifies the secp256k1 signature over it, checks the address is the signer's, asserts `H(category, address)` is under `merkle_root`, and emits a public `nullifier = Poseidon2(DOMAIN_SEPARATOR, signature)`. A user eligible under several categories generates one proof per category (same signature, so the same nullifier under each category).

The verifying backend only reads the public interface: `merkle_root` must equal the latest generated tree root, and the `(category, nullifier)` pair must be unseen.

```shell
nargo test      # 6 tests, incl. pinned parity values shared with tests/eligibility-tree.test.ts
nargo compile   # target/eligibility.json (gitignored)
```

Built with nargo `1.0.0-beta.20` (`noirup -v 1.0.0-beta.20`).
