import { bytesToHex, hexToBytes } from "@obsidion/passkey-web"
import type { PasskeyAssertion, PasskeyRegistration } from "../../src/protocol"

/** What iOS answers for a new iCloud Keychain passkey, as the app hands it to the page. */
export const CREDENTIAL = "q83v"
export const X = new Uint8Array(32).fill(0x11)
export const Y = new Uint8Array(32).fill(0x22)
export const PRF = { first: "aa".repeat(32), second: "bb".repeat(32) }
const ICLOUD = "fbfc3007154e4ecc8c0b6e020557d7bd"
/** User present and verified, backup eligible and backed up. */
export const FLAGS = 0x01 | 0x04 | 0x08 | 0x10
const ATTESTED = 0x40

/** A `none` attestation object holding `flags`, a key on `curve` (1 is P-256) and `aaguid`'s id. */
export function attestation({ flags = FLAGS | ATTESTED, curve = 1, aaguid = ICLOUD } = {}): string {
  // {1: 2, 3: -7, -1: curve, -2: x, -3: y}
  const cose = [0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, curve, 0x21, 0x58, 0x20, ...X]
  cose.push(0x22, 0x58, 0x20, ...Y)
  // rpIdHash, flags, counter, provider id, a one-byte credential id, the key.
  const authData = [...new Array<number>(32).fill(0), flags, 0, 0, 0, 0]
  authData.push(...hexToBytes(aaguid.replaceAll("-", "")), 0, 1, 0xaa, ...cose)
  const text = (s: string) => [0x60 + s.length, ...new TextEncoder().encode(s)]
  const object = [0xa3, ...text("fmt"), ...text("none"), ...text("attStmt"), 0xa0]
  object.push(...text("authData"), 0x58, authData.length, ...authData)
  return bytesToHex(new Uint8Array(object))
}

export const registration = (over: Partial<PasskeyRegistration> = {}): PasskeyRegistration => ({
  credentialId: CREDENTIAL,
  attestationObject: attestation(),
  clientDataJSON: "7b7d",
  attachment: "platform",
  ...over,
})

/** A sign-in's authenticator data, holding `flags`. */
export const authenticatorData = (flags: number): string =>
  bytesToHex(new Uint8Array([...new Array<number>(32).fill(0), flags, 0, 0, 0, 1]))

/** The new passkey's PRF, read when its creation gave none. */
export const read: PasskeyAssertion = {
  credentialId: CREDENTIAL,
  authenticatorData: authenticatorData(FLAGS),
  clientDataJSON: "7b7d",
  signature: "30",
  attachment: "platform",
  prfFirst: PRF.first,
  prfSecond: PRF.second,
}
