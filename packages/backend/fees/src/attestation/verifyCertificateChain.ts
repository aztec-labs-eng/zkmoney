import { AsnParser, AsnSerializer } from "@peculiar/asn1-schema"
import { Certificate, SubjectPublicKeyInfo } from "@peculiar/asn1-x509"
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js"
import { p256, p384 } from "@noble/curves/nist.js"

const SIGNATURE_ALGORITHM_OIDS: Record<
  string,
  { digest: "SHA256" | "SHA384" | "SHA512"; sig: "ECDSA" | "RSA" }
> = {
  "1.2.840.10045.4.3.2": { digest: "SHA256", sig: "ECDSA" },
  "1.2.840.10045.4.3.3": { digest: "SHA384", sig: "ECDSA" },
  "1.2.840.10045.4.3.4": { digest: "SHA512", sig: "ECDSA" },
  "1.2.840.113549.1.1.11": { digest: "SHA256", sig: "RSA" },
  "1.2.840.113549.1.1.12": { digest: "SHA384", sig: "RSA" },
  "1.2.840.113549.1.1.13": { digest: "SHA512", sig: "RSA" },
}

/** Uncompressed EC point (0x04|X|Y) for ECDSA certs; raw bit-string bytes for RSA. */
export function extractPublicKey(certDer: Uint8Array): { algorithm: string; key: Uint8Array } {
  const cert = AsnParser.parse(certDer, Certificate)
  const pubKeyInfo = cert.tbsCertificate.subjectPublicKeyInfo
  return {
    algorithm: pubKeyInfo.algorithm.algorithm,
    key: new Uint8Array(pubKeyInfo.subjectPublicKey),
  }
}

/** Full SubjectPublicKeyInfo as DER — needed for WebCrypto RSA import and root pinning. */
export function extractSPKI(certDer: Uint8Array): Uint8Array {
  const cert = AsnParser.parse(certDer, Certificate)
  return new Uint8Array(
    AsnSerializer.serialize(cert.tbsCertificate.subjectPublicKeyInfo as SubjectPublicKeyInfo),
  )
}

export function extractSignature(cert: Certificate): Uint8Array {
  return new Uint8Array(cert.signatureValue)
}

export function getSignatureAlgorithm(cert: Certificate): { digest: string; sig: string } {
  const oid = cert.signatureAlgorithm.algorithm
  const alg = SIGNATURE_ALGORITHM_OIDS[oid]
  if (!alg) throw new Error(`Unsupported signature algorithm OID: ${oid}`)
  return alg
}

// Extract the exact TBS bytes from the original DER. Re-serializing the parsed
// TBS can change bytes, which breaks signature verification.
export function getTbsBytes(certDer: Uint8Array): Uint8Array {
  let offset = 0
  if (certDer[offset++] !== 0x30) throw new Error("Invalid certificate: expected SEQUENCE tag")
  const outerLength = certDer[offset++]
  if (outerLength & 0x80) offset += outerLength & 0x7f
  const tbsStart = offset
  if (certDer[offset++] !== 0x30) throw new Error("Invalid TBS certificate: expected SEQUENCE tag")
  let tbsLength = certDer[offset++]
  let lengthOfLength = 0
  if (tbsLength & 0x80) {
    lengthOfLength = tbsLength & 0x7f
    tbsLength = 0
    for (let i = 0; i < lengthOfLength; i++) tbsLength = (tbsLength << 8) | certDer[offset++]
  }
  return certDer.slice(tbsStart, tbsStart + 2 + lengthOfLength + tbsLength)
}

/** DER-encoded ECDSA signature -> fixed-width r||s for the given component size (32 = P-256, 48 = P-384). */
export function derEcdsaToCompact(signatureDer: Uint8Array, componentSize: number): Uint8Array {
  let offset = 0
  if (signatureDer[offset++] !== 0x30)
    throw new Error("Invalid ECDSA signature: expected SEQUENCE tag")
  if (signatureDer[offset] & 0x80) offset += (signatureDer[offset] & 0x7f) + 1
  else offset += 1
  const readInteger = (): Uint8Array => {
    if (signatureDer[offset++] !== 0x02)
      throw new Error("Invalid ECDSA signature: expected INTEGER tag")
    let length = signatureDer[offset++]
    if (length & 0x80) {
      const n = length & 0x7f
      length = 0
      for (let i = 0; i < n; i++) length = (length << 8) | signatureDer[offset++]
    }
    let value = signatureDer.slice(offset, offset + length)
    offset += length
    while (value.length > 1 && value[0] === 0) value = value.slice(1)
    if (value.length > componentSize)
      throw new Error("Invalid ECDSA signature: component too large")
    return value
  }
  const r = readInteger()
  const s = readInteger()
  const compact = new Uint8Array(componentSize * 2)
  compact.set(r, componentSize - r.length)
  compact.set(s, componentSize * 2 - s.length)
  return compact
}

export function verifyECDSASignature(
  tbs: Uint8Array,
  signatureDer: Uint8Array,
  publicKey: Uint8Array,
  digest: string,
): boolean {
  const curve = publicKey.length <= 65 ? p256 : p384
  const componentSize = publicKey.length <= 65 ? 32 : 48
  const signature = derEcdsaToCompact(signatureDer, componentSize)
  const messageHash =
    digest === "SHA256" ? sha256(tbs) : digest === "SHA384" ? sha384(tbs) : sha512(tbs)
  const isValid = curve.verify(signature, messageHash, publicKey, { prehash: false, lowS: false })
  if (!isValid) throw new Error("ECDSA signature verification failed")
  return true
}

async function verifyRSASignature(
  tbs: Uint8Array,
  signature: Uint8Array,
  publicKeySpki: Uint8Array,
  digest: string,
): Promise<boolean> {
  const hash = digest === "SHA256" ? "SHA-256" : digest === "SHA384" ? "SHA-384" : "SHA-512"
  const cryptoKey = await crypto.subtle.importKey(
    "spki",
    publicKeySpki as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash },
    false,
    ["verify"],
  )
  const isValid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    signature as BufferSource,
    tbs as BufferSource,
  )
  if (!isValid) throw new Error("RSA signature verification failed")
  return true
}

/** Verify that `childCertDer` was signed by `parentCertDer`. Throws on failure. */
export async function verifyCertificateSignature(
  childCertDer: Uint8Array,
  parentCertDer: Uint8Array,
): Promise<boolean> {
  const childCert = AsnParser.parse(childCertDer, Certificate)
  const tbs = getTbsBytes(childCertDer)
  const signature = extractSignature(childCert)
  const { digest, sig } = getSignatureAlgorithm(childCert)
  if (sig === "ECDSA") {
    const { key: parentPublicKey } = extractPublicKey(parentCertDer)
    return verifyECDSASignature(tbs, signature, parentPublicKey, digest)
  }
  return verifyRSASignature(tbs, signature, extractSPKI(parentCertDer), digest)
}

/** Verify each cert in the chain is signed by the next. Throws on the first invalid link. */
export async function verifyCertificateChain(certificateChain: Uint8Array[]): Promise<boolean> {
  if (certificateChain.length < 2) {
    throw new Error("Certificate chain must contain at least 2 certificates")
  }
  for (let i = 0; i < certificateChain.length - 1; i++) {
    const isValid = await verifyCertificateSignature(certificateChain[i], certificateChain[i + 1])
    if (!isValid) throw new Error(`Certificate ${i} signature verification failed`)
  }
  return true
}
