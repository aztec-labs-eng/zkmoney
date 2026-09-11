/**
 * The flat DKIM witness, run through the circuit that decodes it.
 *
 * The claim under test is that `dkimWitnessFields` builds something
 * `invoice_escrow::dkim_seam::verify_dkim` accepts, at every width the escrow verifies. Nothing
 * about that is checkable in TypeScript: the circuit re-hashes the header and verifies RSA over it,
 * and every pointer in the witness indexes into those same bytes, so a wrong offset fails inside the
 * proof rather than here. Running the circuit is the only test that means anything.
 *
 * Execution, not proving. The witness solver runs every assertion; the proof after it adds nothing
 * this file is asking about and costs minutes. The harness circuit is not shipped, so it is not in
 * `circuitSource.ts` and not archived:
 *
 *     cd packages/contracts/circuits/invoiceTree/dkim_seam && nargo compile
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

import { Noir } from "@aztec/noir-noir_js"
import {
  binaryToBytes,
  canonicalizeBody,
  canonicalizeHeaderField,
  decodeBase64,
  encodeBase64,
  stripSignatureValue,
  verifyMessage,
  webCrypto,
} from "@obsidion/mail-core"
import type { KeyLookup } from "@obsidion/mail-core"

import {
  barrettReduction,
  BODY_HASH_INDEX_AT,
  DKIM_WITNESS_FIELDS,
  dkimKeyHash,
  dkimPointers,
  dkimWitnessFields,
  DkimWitnessRefused,
  EXPIRY_AT,
  HEADER_LEN_AT,
  KEY_LIMBS,
  KEY_LIMBS_2048,
  modulusOf,
  MODULUS_AT,
  REDC_AT,
  SDID_AT,
  SIGNATURE_AT,
  SUPPORTED_RSA_BITS,
  toLimbs,
} from "../../src/prove/tree/dkim"
import { payeeDomainHash } from "../../src/prove/tree/sender"

const ARTIFACT = fileURLToPath(
  new URL(
    "../../../contracts/circuits/invoiceTree/dkim_seam/target/invoice_dkim_seam.json",
    import.meta.url,
  ),
)

/** Seconds. After the fixture's `t=` and before any `x=` it carries. */
const NOW = 1780000000

/** A width the escrow does not verify. */
const UNSUPPORTED_BITS = 1536

interface Key {
  pair: CryptoKeyPair
  spki: Uint8Array
}

const keys = new Map<number, Key>()

beforeAll(async () => {
  for (const bits of [...SUPPORTED_RSA_BITS, UNSUPPORTED_BITS]) {
    const pair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: bits,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair
    keys.set(bits, { pair, spki: new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)) })
  }
})

interface Fixture {
  bits?: number
  from?: string
  domain?: string
  body?: string
  extraTags?: string
}

/** A message this repo signed itself, so the preimage under test is one a real RSA check passed. */
async function signedMessage(fixture: Fixture = {}): Promise<{ raw: Uint8Array; bodyHash: string }> {
  const from = `From: ${fixture.from ?? "Harbour Freight Billing <billing@harbourfreight.example>"}`
  const headers = [
    from,
    "To: accounts@buyer.example",
    "Subject: March statement",
    "Date: Tue, 07 Apr 2026 09:14:22 +0000",
  ]
  const body = fixture.body ?? "Total amount due 1,240.00\r\n"
  const names = ["from", "to", "subject", "date"]
  const bodyHash = encodeBase64(
    await webCrypto.sha256(binaryToBytes(canonicalizeBody(body, "relaxed"))),
  )

  const unsigned =
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${fixture.domain ?? "harbourfreight.example"};` +
    ` s=s2026; t=1775553262; h=${names.join(":")}; ${fixture.extraTags ?? ""}bh=${bodyHash}; b=`

  let block = ""
  for (const name of names) {
    const picked = headers.find((h) => h.toLowerCase().startsWith(`${name}:`))!
    block += canonicalizeHeaderField(picked, "relaxed") + "\r\n"
  }
  const signedData = binaryToBytes(
    block + canonicalizeHeaderField(stripSignatureValue(unsigned), "relaxed"),
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.get(fixture.bits ?? 2048)!.pair.privateKey,
      signedData,
    ),
  )
  return {
    raw: binaryToBytes(
      [unsigned + encodeBase64(signature), ...headers].join("\r\n") + "\r\n\r\n" + body,
    ),
    bodyHash,
  }
}

const keyFound = (bits: number): KeyLookup => async () => ({
  status: "found",
  records: [
    {
      keyType: "rsa",
      publicKey: keys.get(bits)!.spki,
      hashAlgorithms: null,
      serviceTypes: null,
      testingMode: false,
    },
  ],
  dnssecValidated: true,
})

async function witnessFor(fixture: Fixture = {}) {
  const { raw, bodyHash } = await signedMessage(fixture)
  const verification = await verifyMessage(raw, {
    now: NOW * 1000,
    lookupKey: keyFound(fixture.bits ?? 2048),
  })
  expect(verification.outcome).toBe("verified-and-aligned")
  expect(verification.preimage).not.toBeNull()
  return { verification, bodyHash }
}

describe("the flat DKIM witness", () => {
  it("carries the bytes the signature was made over", async () => {
    const { verification } = await witnessFor()
    const header = verification.preimage!.header
    // The signature's own field is appended last, which is what the circuit pins it to.
    expect(header.startsWith("from:")).toBe(true)
    expect(header.slice(header.lastIndexOf("dkim-signature:"))).toMatch(/ b=$/)

    const fields = await dkimWitnessFields(verification.preimage!)
    expect(fields).toHaveLength(DKIM_WITNESS_FIELDS)
    expect(BigInt(fields[HEADER_LEN_AT]!)).toBe(BigInt(header.length))
    expect(BigInt(fields[EXPIRY_AT]!)).toBe(0n)
  })

  it("points at the signing domain and the body hash inside the header", async () => {
    const { verification, bodyHash } = await witnessFor()
    const header = verification.preimage!.header
    const pointers = dkimPointers(header)

    expect(header.slice(pointers.sdid.index, pointers.sdid.index + pointers.sdid.length)).toBe(
      "harbourfreight.example",
    )
    expect(
      header.slice(
        pointers.fromDomain.index,
        pointers.fromDomain.index + pointers.fromDomain.length,
      ),
    ).toBe("harbourfreight.example")
    expect(header.slice(pointers.bodyHashIndex, pointers.bodyHashIndex + 44)).toBe(bodyHash)

    const fields = await dkimWitnessFields(verification.preimage!)
    expect(BigInt(fields[SDID_AT]!)).toBe(BigInt(pointers.sdid.index))
    expect(BigInt(fields[BODY_HASH_INDEX_AT]!)).toBe(BigInt(pointers.bodyHashIndex))
  })

  it("puts a 1024-bit key in the low limbs of each slot, the rest zero", async () => {
    const { verification } = await witnessFor({ bits: 1024 })
    const fields = (await dkimWitnessFields(verification.preimage!)).map((f) => BigInt(f))
    for (const at of [SIGNATURE_AT, MODULUS_AT, REDC_AT]) {
      const slot = fields.slice(at, at + KEY_LIMBS_2048)
      expect(slot.slice(0, KEY_LIMBS[1024]).some((limb) => limb !== 0n)).toBe(true)
      expect(slot.slice(KEY_LIMBS[1024])).toEqual(Array(KEY_LIMBS_2048 - KEY_LIMBS[1024]).fill(0n))
    }
  })

  it("refuses a key of a width the escrow does not verify", async () => {
    const { verification } = await witnessFor({ bits: UNSUPPORTED_BITS })
    await expect(dkimWitnessFields(verification.preimage!)).rejects.toThrow(DkimWitnessRefused)
    await expect(dkimWitnessFields(verification.preimage!)).rejects.toThrow(/1536-bit RSA/)
  })
})

describe.each(SUPPORTED_RSA_BITS)("invoice_escrow::dkim_seam over a %i-bit key", (bits) => {
  const noir = () => {
    if (!existsSync(ARTIFACT)) {
      throw new Error(`compile the harness first: (cd ${ARTIFACT.replace(/\/target\/.*/, "")} && nargo compile)`)
    }
    return new Noir(JSON.parse(readFileSync(ARTIFACT, "utf8")))
  }

  it(
    "verifies the signature and reads bh= back out of the header",
    async () => {
      const { verification, bodyHash } = await witnessFor({ bits })
      const dkim = await dkimWitnessFields(verification.preimage!)

      const { returnValue } = await noir().execute({ dkim, now: NOW } as never)
      const out = (returnValue as string[]).map((f) => BigInt(f))

      // The circuit decoded `bh=` out of the header it verified RSA over, so this equality is the
      // signature attesting the digest, not a base64 round trip.
      expect(out.slice(0, 32).map(Number)).toEqual([...decodeBase64(bodyHash)!])
      // A nullifier and both identity hashes are non-trivial, so the Poseidon2 half ran.
      expect(out.slice(32).every((f) => f !== 0n)).toBe(true)
    },
    120_000,
  )

  it(
    "publishes the payee field and the registry's key entry the mirrors compute",
    async () => {
      const { verification } = await witnessFor({
        bits,
        from: "Billing <billing@nordwind.example>",
        domain: "mail.nordwind.example",
      })
      const dkim = await dkimWitnessFields(verification.preimage!)
      const { returnValue } = await noir().execute({ dkim, now: NOW } as never)
      const out = (returnValue as string[]).map((f) => BigInt(f))

      // The payee is the From domain; the key entry is bound to `d=`, which here is a subdomain,
      // and taken over the key's own limbs.
      expect(out[32]).toBe(payeeDomainHash("nordwind.example"))
      const modulus = await modulusOf(keys.get(bits)!.spki)
      const limbs = KEY_LIMBS[bits]
      expect(out[33]).toBe(
        dkimKeyHash(
          "mail.nordwind.example",
          toLimbs(modulus, limbs),
          toLimbs(barrettReduction(modulus, bits), limbs),
        ),
      )
    },
    120_000,
  )

  it(
    "refuses a header with a byte moved in it",
    async () => {
      const { verification } = await witnessFor({ bits })
      const dkim = await dkimWitnessFields(verification.preimage!)
      // One bit of the first packed field, which is a byte of the From field the RSA covers.
      dkim[0] = `0x${(BigInt(dkim[0]!) ^ 1n).toString(16).padStart(64, "0")}`
      await expect(noir().execute({ dkim, now: NOW } as never)).rejects.toThrow()
    },
    120_000,
  )

  it(
    "refuses a signing domain pointer that does not point at d=",
    async () => {
      const { verification } = await witnessFor({ bits })
      const dkim = await dkimWitnessFields(verification.preimage!)
      dkim[SDID_AT] = `0x${(BigInt(dkim[SDID_AT]!) + 1n).toString(16).padStart(64, "0")}`
      await expect(noir().execute({ dkim, now: NOW } as never)).rejects.toThrow()
    },
    120_000,
  )
})
