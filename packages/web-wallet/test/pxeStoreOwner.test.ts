// @vitest-environment node
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { KeyStore } from "@aztec-labs/key-store"
import { openTmpStore } from "@aztec-labs/kv-store/lmdb"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { describe, expect, it } from "vitest"
import { keepOnlyOwnerKeys } from "../src/platform/storage/createPxeStore"

async function addAccount(store: ReturnType<typeof openTmpStore>, secretKey: Fr): Promise<string> {
  const k = await deriveKeys(secretKey)
  const { address } = await new KeyStore(store).addAccount(
    {
      masterNullifierHidingSecretKey: k.masterNullifierHidingSecretKey,
      masterIncomingViewingSecretKey: k.masterIncomingViewingSecretKey,
      masterOutgoingViewingSecretKey: k.masterOutgoingViewingSecretKey,
      masterTaggingSecretKey: k.masterTaggingSecretKey,
      masterMessageSigningPublicKey: k.masterMessageSigningPublicKey,
      masterFallbackPublicKey: k.masterFallbackPublicKey,
    },
    Fr.random(),
  )
  return address.toString()
}

const accountsIn = async (store: ReturnType<typeof openTmpStore>) =>
  (await new KeyStore(store).getAccounts()).map(String)

describe("keepOnlyOwnerKeys", () => {
  it("keeps the owner and a rotated account under the same keys", async () => {
    const store = openTmpStore(true)
    const msk = Fr.random()
    const owner = await addAccount(store, msk)
    const rotated = await addAccount(store, msk)
    expect(await keepOnlyOwnerKeys(store, owner)).toBe(false)
    expect(await accountsIn(store)).toEqual(expect.arrayContaining([owner, rotated]))
  })

  it("clears a store that also holds another person's account", async () => {
    const store = openTmpStore(true)
    const owner = await addAccount(store, Fr.random())
    await addAccount(store, Fr.random())
    expect(await keepOnlyOwnerKeys(store, owner)).toBe(true)
    expect(await accountsIn(store)).toEqual([])
  })

  it("clears a store the owner is not in, or that has no owner", async () => {
    const store = openTmpStore(true)
    await addAccount(store, Fr.random())
    expect(await keepOnlyOwnerKeys(store, "0x" + "1".repeat(64))).toBe(true)
    await addAccount(store, Fr.random())
    expect(await keepOnlyOwnerKeys(store, undefined)).toBe(true)
    expect(await keepOnlyOwnerKeys(store, undefined)).toBe(false)
  })
})
