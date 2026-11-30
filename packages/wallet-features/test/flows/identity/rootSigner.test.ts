import { WebAuthnAlphaAuthProvider } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { rootSigner } from "../../../src/flows/identity/rootSigner"

const ROOT = "a1".repeat(64)
const BACKUP = "b2".repeat(64)
const signerOf = (key: string) =>
  Object.assign(Object.create(WebAuthnAlphaAuthProvider.prototype), {
    getPubkeys: async () => [
      Buffer.from(key.slice(0, 64), "hex"),
      Buffer.from(key.slice(64), "hex"),
    ],
    signChallenge: async () => Buffer.from(key, "hex"),
  })
const twoKey = (pubkey: string, isMskRoot: boolean) => ({
  credentialId: `${pubkey.slice(0, 4)}-credential`,
  l2Address: "0x0002",
  pubkey,
  isMskRoot,
  passkeySet: [ROOT, BACKUP],
})
/** The session's passkey `key` over `record`; the auth service hands out a signer for the key asked. */
function opened(key: string, record?: object) {
  const secretKey = { toString: () => "0x01" }
  const provider = signerOf(key)
  const account = { getAddress: () => "0x0002", getAuthProvider: () => provider } as never
  const auth = {
    sessionKeys: async () => ({ secretKey, authProvider: provider }),
    accountRecord: async () => record,
    providerFor: ({ pubkeyHex }: { pubkeyHex: string }) => signerOf(pubkeyHex),
  } as never
  return {
    secretKey,
    run: () =>
      rootSigner(account, auth, { sessionChanged: () => new Error("the session changed") }),
  }
}
/** A challenge signed through the provider rootSigner hands out. */
const sign = (provider: unknown) =>
  (provider as WebAuthnAlphaAuthProvider).signChallenge(Buffer.alloc(32))
const keyOf = async (provider: { getPubkeys(): Promise<Buffer[]> }) =>
  Buffer.concat(await provider.getPubkeys()).toString("hex")

describe("rootSigner", () => {
  it("signs as the session's passkey for an account with no record", async () => {
    const { secretKey, run } = opened(ROOT)
    const { root, provider, secretKey: key } = await run()
    expect(root).toBe(ROOT)
    expect(key).toBe(secretKey)
    expect(await sign(provider)).toEqual(Buffer.from(ROOT, "hex"))
  })

  it("signs as the root under the root passkey of a rotated account", async () => {
    const { run } = opened(ROOT, twoKey(ROOT, true))
    const { root, provider } = await run()
    expect(root).toBe(ROOT)
    expect(await keyOf(provider)).toBe(ROOT)
    expect(await sign(provider)).toEqual(Buffer.from(ROOT, "hex"))
  })

  it("names the root under the backup passkey, and refuses to sign as it", async () => {
    const { secretKey, run } = opened(BACKUP, twoKey(BACKUP, false))
    const { root, provider, secretKey: key } = await run()
    expect(root).toBe(ROOT)
    expect(key).toBe(secretKey)
    expect(await keyOf(provider)).toBe(ROOT)
    await expect(sign(provider)).rejects.toMatchObject({
      code: "backupPasskey.firstPasskeyRequired",
    })
  })
})
