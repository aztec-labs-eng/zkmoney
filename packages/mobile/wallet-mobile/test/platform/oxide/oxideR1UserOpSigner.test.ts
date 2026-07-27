import { describe, expect, it, vi } from "vitest"
import { p256 } from "@noble/curves/p256"
import { sha256 } from "@noble/hashes/sha256"
import { hexToBytes, sliceHex, type Hex } from "viem"

import { makeOxideR1UserOpSigner } from "../../../src/platform/oxide/oxideR1UserOpSigner"

const PRIV = hexToBytes(`0x${"07".repeat(32)}`)
const PUB = p256.getPublicKey(PRIV, false) // 0x04 ‖ x ‖ y
const PUBKEY = `0x${Buffer.from(PUB.slice(1)).toString("hex")}` // x‖y (drop 0x04)
const QX = `0x${Buffer.from(PUB.slice(1, 33)).toString("hex")}`

const AUTHENTICATOR_DATA = `0x${"ab".repeat(37)}`
const CLIENT_DATA_JSON = `{"type":"webauthn.get","challenge":"AAAA"}`

function webauthnMessageHash(): Uint8Array {
  const authData = hexToBytes(AUTHENTICATOR_DATA)
  const clientHash = sha256(new TextEncoder().encode(CLIENT_DATA_JSON))
  const message = new Uint8Array(authData.length + clientHash.length)
  message.set(authData)
  message.set(clientHash, authData.length)
  return sha256(message)
}

// A passkey that signs the fixed clientDataJSON with the fixed key, ignoring the challenge
// (index resolution + encoding are what this suite pins, not the assertion's challenge binding).
function fakePasskey() {
  const sig = p256.sign(webauthnMessageHash(), PRIV, { lowS: true })
  const signature = `0x${sig.r.toString(16).padStart(64, "0")}${sig.s.toString(16).padStart(64, "0")}`
  return {
    sign: vi.fn(async () => ({
      signature,
      webauthn: {
        authenticatorData: AUTHENTICATOR_DATA,
        clientDataJSON: CLIENT_DATA_JSON,
        challengeIndex: CLIENT_DATA_JSON.indexOf('"challenge"'),
        typeIndex: CLIENT_DATA_JSON.indexOf('"type"'),
      },
    })),
  }
}

const authKey = (qx: string) => ({ key: { qx, qy: "0x00" }, metadata: "0x" }) as const
const USER_OP_HASH = `0x${"11".repeat(32)}` as Hex

describe("makeOxideR1UserOpSigner", () => {
  it("encodes the on-chain index of the matching auth key", async () => {
    const passkey = fakePasskey()
    const sign = makeOxideR1UserOpSigner({
      passkey,
      credentialId: "cred-1",
      pubkey: PUBKEY,
      getAuthKeys: async () => [authKey("0xdead"), authKey(QX)], // device key at index 1
    })
    const out = await sign(USER_OP_HASH)
    expect(BigInt(sliceHex(out, 0, 32))).toBe(1n)
    expect(passkey.sign).toHaveBeenCalledWith(USER_OP_HASH, "cred-1")
  })

  it("matches qx case-insensitively", async () => {
    const sign = makeOxideR1UserOpSigner({
      passkey: fakePasskey(),
      credentialId: "c",
      pubkey: PUBKEY,
      getAuthKeys: async () => [authKey(QX.toUpperCase().replace("0X", "0x"))],
    })
    expect(BigInt(sliceHex(await sign(USER_OP_HASH), 0, 32))).toBe(0n)
  })

  it("fails loud when the device passkey is not an installed auth key", async () => {
    const sign = makeOxideR1UserOpSigner({
      passkey: fakePasskey(),
      credentialId: "c",
      pubkey: PUBKEY,
      getAuthKeys: async () => [authKey("0xdead")],
    })
    await expect(sign(USER_OP_HASH)).rejects.toThrow(/not an installed auth key/)
  })
})
