import { Fr } from "@aztec-labs/aztec.js/fields"
import { secp256k1 } from "@noble/curves/secp256k1"
import { describe, expect, it } from "vitest"
import { deriveVaultKeys } from "../../../src/services/card/vaultKeys.js"
import { recoverDigest, signRecovery } from "../../../src/services/card/vaultRecoverySigning.js"

const MSK = new Fr(0x0123456789abcdef0123456789abcdefn)
const ARGS = { vault: 0x1234n, newController: 0x5678n, nonce: 99n }

// Vectors from `recoverDigest` and `vaultKeysOf` of the Card System repo's packages/l2 for the same inputs.
describe("recovery signing", () => {
  it("makes the digest that the Vault checks", async () => {
    expect((await recoverDigest(ARGS)).toString(16)).toBe(
      "5c248977e05468d9105193ef2ede02957e76edfd7aeaf441321600ff12ab537",
    )
  })

  it("signs it with the recovery key of the account secret, as the Card System's code does", async () => {
    const keys = await deriveVaultKeys(MSK, 0)
    const sig = await signRecovery(keys.recovery.secretKey, ARGS)
    expect(sig.r.toString(16)).toBe(
      "f155ed5c2427b7990563c3f71e94b66a181097cbf19c6ab3c5030e94f5c58ee9",
    )
    expect(sig.s.toString(16)).toBe(
      "6b942be28266fd7550be90830c6b5ea09f21eab48e8373f26e3c25ee26e956dd",
    )
  })

  it("verifies under the recovery public key, and not for another controller or nonce", async () => {
    const keys = await deriveVaultKeys(MSK, 0)
    const sig = await signRecovery(keys.recovery.secretKey, ARGS)
    const pub = secp256k1.ProjectivePoint.fromAffine({
      x: keys.recovery.publicKey.x,
      y: keys.recovery.publicKey.y,
    })
    const ok = async (a: typeof ARGS) =>
      secp256k1.verify(
        new secp256k1.Signature(sig.r, sig.s),
        Uint8Array.from(
          Buffer.from((await recoverDigest(a)).toString(16).padStart(64, "0"), "hex"),
        ),
        pub.toRawBytes(false),
        { prehash: false, lowS: true },
      )
    expect(await ok(ARGS)).toBe(true)
    expect(await ok({ ...ARGS, newController: 1n })).toBe(false)
    expect(await ok({ ...ARGS, nonce: 100n })).toBe(false)
  })
})
