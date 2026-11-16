// @vitest-environment node
/** The account passkey OxideAccount verifies, over the wallet's auth provider. */
import { describe, expect, it } from "vitest"
import { bytesToHex, type Hex } from "viem"
import { WebAuthnAlphaAuthProvider, type AlphaAuthProvider } from "@obsidion/sdk"
import { oxideAccountPasskey } from "../../src/oxide/oxideAccountPasskey"

const X = Buffer.alloc(32, 1)
const Y = Buffer.alloc(32, 2)
const CHALLENGE = `0x${"aa".repeat(32)}` as Hex

/** A passkey whose authenticator answers with `clientDataJSON`. */
const answering = (clientDataJSON: string) =>
  new WebAuthnAlphaAuthProvider(X, Y, async (challenge) => {
    if (bytesToHex(challenge) !== CHALLENGE) throw new Error("asked to sign another challenge")
    return {
      signature: new Uint8Array([...new Uint8Array(32).fill(3), ...new Uint8Array(32).fill(4)]),
      authenticatorData: new Uint8Array(37).fill(5),
      clientDataJSON: new TextEncoder().encode(clientDataJSON),
    }
  })

describe("oxideAccountPasskey", () => {
  it("is none for a provider that is not a passkey", async () => {
    await expect(oxideAccountPasskey({} as AlphaAuthProvider)).resolves.toBeUndefined()
  })

  it("signs with the challenge and type positions of the client data the authenticator returned", async () => {
    const json = '{"origin":"https://zk.money","type":"webauthn.get","challenge":"qg"}'
    const passkey = await oxideAccountPasskey(answering(json))

    expect(passkey?.key).toEqual({ qx: bytesToHex(X), qy: bytesToHex(Y) })
    await expect(passkey?.sign(CHALLENGE)).resolves.toEqual({
      r: `0x${"03".repeat(32)}`,
      s: `0x${"04".repeat(32)}`,
      authenticatorData: `0x${"05".repeat(37)}`,
      challengeIndex: BigInt(json.indexOf('"challenge":')),
      typeIndex: BigInt(json.indexOf('"type":')),
      clientDataJSON: json,
    })
  })

  it.each([
    ["no challenge", '{"type":"webauthn.get"}'],
    ["no type", '{"challenge":"qg"}'],
  ])("refuses client data with %s", async (_, json) => {
    const passkey = await oxideAccountPasskey(answering(json))

    await expect(passkey?.sign(CHALLENGE)).rejects.toThrow()
  })
})
