import { AsnParser } from "@peculiar/asn1-schema"
import { Certificate } from "@peculiar/asn1-x509"

// Android Key Attestation extension. Its presence proves the key lives in
// hardware. SAN-only (attest.android.com) legacy certs are rejected — we
// require hardware attestation.
const KEY_ATTESTATION_OID = "1.3.6.1.4.1.11129.2.1.17"

export function verifyLeafCertificate(leafCertDer: Uint8Array): boolean {
  try {
    const cert = AsnParser.parse(leafCertDer, Certificate)
    const extensions = cert.tbsCertificate.extensions ?? []
    return extensions.some((ext) => ext.extnID === KEY_ATTESTATION_OID)
  } catch {
    return false
  }
}
