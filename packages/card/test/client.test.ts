import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { CardClient } from "../src/client.js"
import { bindChallenge, deriveCardAuthKey } from "../src/auth.js"
import { SoftwarePasskey, assertionDigest } from "../src/passkey.js"
import { fromHex, verifyDigest } from "../src/p256.js"
import type { FetchLike } from "../src/api.js"
import type { CardChain } from "../src/vault.js"

const SECRET = new Fr(0x1234567890abcdefn)
const ADDRESS = {
  toString: () => "0x0abc",
  toBigInt: () => 0x0abcn,
}
const instance = { address: "0x0abc", salt: "0x5a", immutablesHash: "0x1m", initializationHash: "0x1h" }

function chain(): CardChain {
  return {
    wallet: {},
    account: { getAddress: () => ADDRESS, getContractInstance: async () => instance },
    tokenContract: {},
    teeSigner: {},
    program: {},
  } as unknown as CardChain
}

describe("CardClient bind", () => {
  it("binds the card auth key with a passkey assertion, then signs later requests with it", async () => {
    const calls: { url: string; headers: Record<string, string>; body?: string }[] = []
    const fetchLike: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body })
      if (url.endsWith("/auth/challenge")) {
        return { status: 200, text: async () => JSON.stringify({ serverSalt: "aabbccdd", nonce: "0a0b", expiresAt: "1" }) }
      }
      if (url.endsWith("/auth/bind")) return { status: 200, text: async () => JSON.stringify({ ok: true }) }
      return { status: 200, text: async () => JSON.stringify({ status: "approved" }) }
    }
    const passkey = new SoftwarePasskey(0x2222n)
    const client = new CardClient({
      chain: chain(),
      baseUrl: "http://card.test",
      accountSecret: SECRET,
      passkey,
      fetch: fetchLike,
      now: () => 1765000000,
    })
    await client.bind()

    const bind = JSON.parse(calls[1]!.body!)
    const cardAuth = deriveCardAuthKey(SECRET.toBuffer(), "aabbccdd")
    expect(bind.cardAuthPub.x).toBe(`0x${Buffer.from(cardAuth.publicKey.x).toString("hex")}`)
    expect(bind.instance).toEqual(instance)
    const challenge = bindChallenge(0x0abcn, cardAuth.publicKey, "0a0b")
    const clientData = JSON.parse(new TextDecoder().decode(fromHex(bind.webauthn.clientDataJSON)))
    expect(clientData.challenge).toBe(Buffer.from(challenge).toString("base64url"))
    expect(
      verifyDigest(
        passkey.publicKey,
        assertionDigest(fromHex(bind.webauthn.authenticatorData), fromHex(bind.webauthn.clientDataJSON)),
        fromHex(bind.webauthn.signature),
      ),
    ).toBe(true)

    await client.application()
    expect(calls[2]!.headers["x-card-sig"]).toBeDefined()
    expect(calls[2]!.headers["x-card-account"]).toBe("0x0abc")
  })
})
