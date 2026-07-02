import { describe, it, expect } from "vitest"
import { AsnSerializer, OctetString } from "@peculiar/asn1-schema"
import {
  Certificate,
  Extension,
  Extensions,
  GeneralName,
  SubjectAlternativeName,
} from "@peculiar/asn1-x509"
import {
  verifyCertificateSignature,
  verifyCertificateChain,
  extractPublicKey,
  extractSPKI,
  extractSignature,
} from "../../src/attestation/verifyCertificateChain.js"
import { verifyLeafCertificate } from "../../src/attestation/verifyLeafCert.js"
import { isPinnedGoogleRoot } from "../../src/attestation/googleRoots.js"
import { getCert, getCertBytes } from "./fixtures/certificates.js"

describe("verifyLeafCertificate", () => {
  it("accepts a leaf with the Key Attestation extension", () => {
    expect(verifyLeafCertificate(getCertBytes(0))).toBe(true)
  })

  it("rejects a cert without the Key Attestation extension", () => {
    expect(verifyLeafCertificate(getCertBytes(1))).toBe(false)
  })

  it("rejects a SAN-only (attest.android.com) legacy cert — hardware attestation required", () => {
    const san = new SubjectAlternativeName([new GeneralName({ dNSName: "attest.android.com" })])
    const cert = new Certificate()
    cert.tbsCertificate.extensions = new Extensions([
      new Extension({
        extnID: "2.5.29.17",
        extnValue: new OctetString(AsnSerializer.serialize(san)),
      }),
    ])
    const certDer = new Uint8Array(AsnSerializer.serialize(cert))
    expect(verifyLeafCertificate(certDer)).toBe(false)
  })

  it("rejects garbage bytes", () => {
    expect(verifyLeafCertificate(new Uint8Array([0x00, 0x01, 0x02]))).toBe(false)
  })
})

describe("root pinning", () => {
  it("accepts the Google RSA root (shared key across all published RSA roots)", () => {
    expect(isPinnedGoogleRoot(getCertBytes(4))).toBe(true)
  })

  it("rejects non-root certificates", () => {
    expect(isPinnedGoogleRoot(getCertBytes(0))).toBe(false)
    expect(isPinnedGoogleRoot(getCertBytes(2))).toBe(false)
  })

  it("rejects garbage bytes", () => {
    expect(isPinnedGoogleRoot(new Uint8Array([0x30, 0x00]))).toBe(false)
  })
})

describe("helper functions", () => {
  it("extracts ECDSA P-256 public keys (65 bytes, 0x04 prefix)", () => {
    for (const index of [0, 1, 2]) {
      const { algorithm, key } = extractPublicKey(getCertBytes(index))
      expect(algorithm).toBe("1.2.840.10045.2.1")
      expect(key.length).toBe(65)
      expect(key[0]).toBe(0x04)
    }
  })

  it("extracts the ECDSA P-384 public key of cert 3 (97 bytes)", () => {
    const { algorithm, key } = extractPublicKey(getCertBytes(3))
    expect(algorithm).toBe("1.2.840.10045.2.1")
    expect(key.length).toBe(97)
    expect(key[0]).toBe(0x04)
  })

  it("extracts full SPKI structures", () => {
    const rsaSpki = extractSPKI(getCertBytes(4))
    expect(rsaSpki[0]).toBe(0x30)
    expect(rsaSpki.length).toBeGreaterThan(100)

    const ecSpki = extractSPKI(getCertBytes(1))
    expect(ecSpki[0]).toBe(0x30)
    expect(ecSpki.length).toBeGreaterThan(65)
  })

  it("extracts signatures", () => {
    const ecdsaSig = extractSignature(getCert(1))
    expect(ecdsaSig.length).toBeGreaterThan(60)
    expect(ecdsaSig.length).toBeLessThan(80)

    const rsaSig = extractSignature(getCert(3))
    expect(rsaSig.length).toBeGreaterThan(200)
  })

  it("throws when extracting from invalid data", () => {
    expect(() => extractPublicKey(new Uint8Array([0x30, 0x00]))).toThrow()
    expect(() => extractSPKI(new Uint8Array([0x00, 0x01, 0x02]))).toThrow()
    expect(() => extractPublicKey(new Uint8Array([]))).toThrow()
  })
})

describe("signature verification", () => {
  it("verifies ECDSA P-256 links (leaf <- CA3, CA3 <- CA2... )", async () => {
    await expect(verifyCertificateSignature(getCertBytes(0), getCertBytes(1))).resolves.toBe(true)
    await expect(verifyCertificateSignature(getCertBytes(1), getCertBytes(2))).resolves.toBe(true)
  })

  it("verifies the ECDSA P-384 link (CA3 <- CA2)", async () => {
    await expect(verifyCertificateSignature(getCertBytes(2), getCertBytes(3))).resolves.toBe(true)
  })

  it("verifies the RSA link (CA2 <- root)", async () => {
    await expect(verifyCertificateSignature(getCertBytes(3), getCertBytes(4))).resolves.toBe(true)
  })

  it("fails with the wrong parent certificate", async () => {
    await expect(verifyCertificateSignature(getCertBytes(0), getCertBytes(3))).rejects.toThrow()
  })

  it("fails when the pair is reversed", async () => {
    await expect(verifyCertificateSignature(getCertBytes(2), getCertBytes(1))).rejects.toThrow()
  })

  it("fails on tampered TBS data (ECDSA)", async () => {
    const tampered = getCertBytes(1).slice()
    tampered[100] ^= 0xff
    tampered[101] ^= 0xff
    await expect(verifyCertificateSignature(tampered, getCertBytes(2))).rejects.toThrow(
      "ECDSA signature verification failed",
    )
  })

  it("fails on tampered TBS data (RSA)", async () => {
    const tampered = getCertBytes(3).slice()
    tampered[100] ^= 0xff
    tampered[101] ^= 0xff
    await expect(verifyCertificateSignature(tampered, getCertBytes(4))).rejects.toThrow()
  })

  it("throws on invalid certificate bytes", async () => {
    const invalid = new Uint8Array([0x00, 0x01, 0x02, 0x03])
    await expect(verifyCertificateSignature(invalid, getCertBytes(1))).rejects.toThrow()
    await expect(verifyCertificateSignature(getCertBytes(1), invalid)).rejects.toThrow()
  })

  it("throws on malformed signature DER", async () => {
    const broken = getCertBytes(1).slice()
    broken[broken.length - 100] = 0x00
    await expect(verifyCertificateSignature(getCertBytes(0), broken)).rejects.toThrow()
  })
})

describe("verifyCertificateChain", () => {
  it("verifies the full CA chain", async () => {
    const chain = [getCertBytes(1), getCertBytes(2), getCertBytes(3), getCertBytes(4)]
    await expect(verifyCertificateChain(chain)).resolves.toBe(true)
  })

  it("verifies the full chain including the leaf", async () => {
    const chain = [0, 1, 2, 3, 4].map(getCertBytes)
    await expect(verifyCertificateChain(chain)).resolves.toBe(true)
  })

  it("throws for chains with fewer than 2 certificates", async () => {
    await expect(verifyCertificateChain([getCertBytes(1)])).rejects.toThrow(
      "Certificate chain must contain at least 2 certificates",
    )
    await expect(verifyCertificateChain([])).rejects.toThrow(
      "Certificate chain must contain at least 2 certificates",
    )
  })

  it("throws when a link is invalid", async () => {
    await expect(verifyCertificateChain([getCertBytes(1), getCertBytes(4)])).rejects.toThrow()
  })

  it("throws when a middle certificate is invalid", async () => {
    const chain = [getCertBytes(1), new Uint8Array([0x30, 0x82, 0x00, 0x00]), getCertBytes(3)]
    await expect(verifyCertificateChain(chain)).rejects.toThrow()
  })
})
