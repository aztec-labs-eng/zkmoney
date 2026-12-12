import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import {
  applicationHash,
  applicationMessage,
  claimMessage,
  sessionMessage,
  k1PublicKeyUncompressedHex,
  k1SignatureCompactHex,
  CARD_DOMAINS,
  cardHash,
  cardMessage,
  deriveRecoverySecretKey,
  deriveVaultNullifierSalt,
  deriveVaultSalt,
  deriveVaultSecretKey,
  k1KeyHash,
  k1PublicKey,
  k1PublicKeyHex,
  providerIdField,
  recordMessage,
  recoveryMessage,
  signK1,
  txnHash,
  verifyK1,
  withdrawMessage,
} from "../../src/card/cardCrypto.js"

/** The vectors the Card System services check too. `test/card/card-vectors.json` holds them. */
const vectors = JSON.parse(
  readFileSync(new URL("./card-vectors.json", import.meta.url), "utf8"),
) as Record<string, any>

const fr = (hex: string) => Fr.fromHexString(hex)
const hex = (f: Fr) => f.toString()

describe("card domains", () => {
  it("encodes each domain as the hex of its ASCII text, as the Noir constants do", () => {
    // Fails if a domain drifts from card_lib/constants.nr: a signature would then never verify on L2.
    expect(CARD_DOMAINS.record.toBigInt()).toBe(0x7a6b6d2d7265636f72642d7631n)
    expect(CARD_DOMAINS.withdraw.toBigInt()).toBe(0x7a6b6d2d77697468647261772d7631n)
    expect(CARD_DOMAINS.cardAdd.toBigInt()).toBe(0x7a6b6d2d636172642d6164642d7631n)
    expect(CARD_DOMAINS.cardEnd.toBigInt()).toBe(0x7a6b6d2d636172642d656e642d7631n)
    expect(CARD_DOMAINS.recovery.toBigInt()).toBe(0x7a6b6d2d7265636f766572792d7631n)
    expect(CARD_DOMAINS.key.toBigInt()).toBe(0x7a6b6d2d6b65792d7631n)
  })
})

describe("key derivation", () => {
  const msk = fr(vectors.msk)

  it("gives the same keys for the same master secret", async () => {
    // Fails if a derivation reads anything but (msk, index): a new device would miss the Vault.
    for (const v of vectors.vaults) {
      expect(hex(await deriveVaultSecretKey(msk, v.index))).toBe(v.secretKey)
      expect(hex(await deriveVaultSalt(msk, v.index))).toBe(v.salt)
      expect(hex(await deriveVaultNullifierSalt(msk, v.index))).toBe(v.nullifierSalt)
    }
  })

  it("gives each index its own keys", async () => {
    const a = await deriveVaultSecretKey(msk, 0)
    const b = await deriveVaultSecretKey(msk, 1)
    expect(a.equals(b)).toBe(false)
  })

  it("derives the recovery key and its hash", async () => {
    const sk = await deriveRecoverySecretKey(msk)
    expect(`0x${sk.toString(16).padStart(64, "0")}`).toBe(vectors.recovery.secretKey)
    const pub = k1PublicKey(sk)
    expect(k1PublicKeyHex(pub)).toBe(vectors.recovery.publicKey)
    expect(hex(await k1KeyHash(pub))).toBe(vectors.recovery.keyHash)
  })
})

describe("message hashes", () => {
  const vault = fr(vectors.messages.vault)

  it("hashes a card, a transaction and a provider ID", async () => {
    expect(hex(providerIdField(vectors.ids.card))).toBe(vectors.ids.cardField)
    expect(hex(await cardHash(1n, vectors.ids.card))).toBe(vectors.ids.cardHash)
    expect(hex(await txnHash(1n, vectors.ids.txn))).toBe(vectors.ids.txnHash)
  })

  it("hashes the record, withdraw, card and recovery messages with their domains and fields", async () => {
    // Fails if a field moves or a domain changes: the Vault or the Co-signer would refuse the signature.
    const m = vectors.messages
    expect(
      hex(
        await recordMessage({
          cardHash: fr(vectors.ids.cardHash),
          txnHash: fr(vectors.ids.txnHash),
          seq: BigInt(m.record.seq),
          authTime: BigInt(m.record.authTime),
          debitTotal: BigInt(m.record.debitTotal),
          creditTotal: BigInt(m.record.creditTotal),
        }),
      ),
    ).toBe(m.record.hash)
    expect(
      hex(
        await withdrawMessage({
          vault,
          controller: fr(m.controller),
          amount: BigInt(m.withdraw.amount),
          nonce: fr(m.withdraw.nonce),
          expiry: BigInt(m.withdraw.expiry),
        }),
      ),
    ).toBe(m.withdraw.hash)
    for (const kind of ["add", "end"] as const) {
      expect(
        hex(
          await cardMessage(kind, {
            vault,
            cardHash: fr(vectors.ids.cardHash),
            at: BigInt(m.card.at),
            expiry: BigInt(m.card.expiry),
          }),
        ),
      ).toBe(m.card[kind])
    }
    expect(
      hex(
        await recoveryMessage({
          vault,
          newController: fr(m.recovery.newController),
          expiry: BigInt(m.recovery.expiry),
        }),
      ),
    ).toBe(m.recovery.hash)
  })
})

describe("messages of the Card API and the claim", () => {
  const m = vectors.messages

  it("hashes the claim, the session and the application as the Card API does", async () => {
    // The session and application values were also computed by `@card/card-api` (see CARD-NOTES.md).
    expect(
      hex(
        await claimMessage({
          vault: fr(m.vault),
          controller: fr(m.claim.controller),
          expiry: BigInt(m.claim.expiry),
        }),
      ),
    ).toBe(m.claim.hash)
    expect(hex(await sessionMessage(m.session.challenge, m.session.vault))).toBe(
      m.session.withVault,
    )
    expect(hex(await sessionMessage(m.session.challenge))).toBe(m.session.challengeOnly)
    const h = applicationHash(m.application.applicant)
    expect(hex(h)).toBe(m.application.hash)
    expect(hex(await applicationMessage(h))).toBe(m.application.message)
  })

  it("covers the registration in the session: a changed field changes the message", async () => {
    const changed = { ...m.session.vault, controller: "0x1" }
    expect(hex(await sessionMessage(m.session.challenge, changed))).not.toBe(m.session.withVault)
  })

  it("sends keys and signatures in the shapes the Card API reads", () => {
    const pub = k1PublicKey(BigInt(vectors.signature.secretKey))
    expect(k1PublicKeyUncompressedHex(pub)).toHaveLength(130)
    expect(k1PublicKeyUncompressedHex(pub).startsWith("04")).toBe(true)
    const sig = signK1(BigInt(vectors.signature.secretKey), fr(vectors.signature.message))
    expect(k1SignatureCompactHex(sig)).toHaveLength(128)
  })
})

describe("vectors of the Card System services", () => {
  // `services-vectors.json` is `packages/crypto/vectors.json` of the card repo, made by Python `cryptography`.
  const services = JSON.parse(
    readFileSync(new URL("./services-vectors.json", import.meta.url), "utf8"),
  ) as {
    signatures: {
      secret_key: string
      x: string
      y: string
      message: string
      r: string
      s: string
    }[]
    id_fields: { id: string; field: string }[]
  }

  it("hashes provider IDs to the same fields", () => {
    for (const v of services.id_fields) {
      expect(providerIdField(v.id).toBigInt()).toBe(BigInt(`0x${v.field}`))
    }
  })

  it("derives the same public keys and verifies their signatures", () => {
    for (const v of services.signatures) {
      const pub = k1PublicKey(BigInt(`0x${v.secret_key}`))
      expect(k1PublicKeyUncompressedHex(pub)).toBe(`04${v.x}${v.y}`)
      const half = (h: string) => [BigInt(`0x${h}`) >> 128n, BigInt(`0x${h}`) & ((1n << 128n) - 1n)]
      const [r_hi, r_lo] = half(v.r)
      const [s_hi, s_lo] = half(v.s)
      expect(
        verifyK1(pub, { r_hi: r_hi!, r_lo: r_lo!, s_hi: s_hi!, s_lo: s_lo! }, fr(`0x${v.message}`)),
      ).toBe(true)
    }
  })
})

describe("secp256k1 signatures", () => {
  it("signs deterministically and low-s, and an independent library verifies it", async () => {
    // The vector's signature was verified by Python `cryptography` (see card-vectors.json `checkedWith`).
    const sk = BigInt(vectors.signature.secretKey)
    const message = fr(vectors.signature.message)
    const sig = signK1(sk, message)
    expect(sig).toEqual({
      r_hi: BigInt(vectors.signature.r_hi),
      r_lo: BigInt(vectors.signature.r_lo),
      s_hi: BigInt(vectors.signature.s_hi),
      s_lo: BigInt(vectors.signature.s_lo),
    })
    expect(sig.s_hi < 1n << 127n).toBe(true)
    expect(verifyK1(k1PublicKey(sk), sig, message)).toBe(true)
  })

  it("refuses a signature of another message", () => {
    const sk = 12345n
    const sig = signK1(sk, new Fr(1))
    expect(verifyK1(k1PublicKey(sk), sig, new Fr(2))).toBe(false)
  })
})
