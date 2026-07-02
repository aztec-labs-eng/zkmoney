import { AsnParser } from "@peculiar/asn1-schema"
import { Certificate } from "@peculiar/asn1-x509"

export interface RevocationStatus {
  isRevoked: boolean
  serialNumber: string
  reason?: string
  status?: string
}

interface RevocationList {
  entries: Record<string, { status: string; reason: string }>
}

const REVOCATION_LIST_URL = "https://android.googleapis.com/attestation/status"
const CACHE_TTL_MS = 60_000

let cachedRevocationList: RevocationList | null = null
let lastFetchTime = 0

async function getRevocationList(): Promise<RevocationList> {
  const now = Date.now()
  if (cachedRevocationList && now - lastFetchTime < CACHE_TTL_MS) {
    return cachedRevocationList
  }
  try {
    const response = await fetch(REVOCATION_LIST_URL)
    if (!response.ok) throw new Error(`revocation list fetch failed: HTTP ${response.status}`)
    const list = (await response.json()) as RevocationList
    if (!list || typeof list.entries !== "object") throw new Error("malformed revocation list")
    cachedRevocationList = list
    lastFetchTime = now
    return list
  } catch (error) {
    // Stale fallback keeps verification available through transient fetch failures.
    if (cachedRevocationList) return cachedRevocationList
    throw new Error("Failed to load certificate revocation list")
  }
}

export function clearRevocationCache(): void {
  cachedRevocationList = null
  lastFetchTime = 0
}

export function extractSerialNumber(certDer: Uint8Array): { hex: string; decimal: string } {
  try {
    const cert = AsnParser.parse(certDer, Certificate)
    const hex = Buffer.from(new Uint8Array(cert.tbsCertificate.serialNumber)).toString("hex")
    const decimal = BigInt("0x" + hex).toString(10)
    return { hex, decimal }
  } catch {
    throw new Error("Failed to extract certificate serial number")
  }
}

export async function checkCertificateRevocation(certDer: Uint8Array): Promise<RevocationStatus> {
  try {
    const { hex, decimal } = extractSerialNumber(certDer)
    const entries = (await getRevocationList()).entries
    // Google's list mixes hex and decimal serials — check both encodings.
    for (const serial of [hex, decimal]) {
      const entry = entries[serial]
      if (entry) {
        return { isRevoked: true, serialNumber: serial, status: entry.status, reason: entry.reason }
      }
    }
    return { isRevoked: false, serialNumber: decimal }
  } catch {
    throw new Error("Failed to check certificate revocation status")
  }
}

export async function checkCertificateChainRevocation(
  certificateChain: Uint8Array[],
): Promise<RevocationStatus[]> {
  return Promise.all(certificateChain.map((cert) => checkCertificateRevocation(cert)))
}

/** First revoked cert in the chain, or null. */
export async function findRevokedCertificate(
  certificateChain: Uint8Array[],
): Promise<RevocationStatus | null> {
  const statuses = await checkCertificateChainRevocation(certificateChain)
  return statuses.find((status) => status.isRevoked) ?? null
}
