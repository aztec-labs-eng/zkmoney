import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { deriveDonationRelay, donationRelaySecret } from "./donationRelay.js"
import { registerPaylinkContractWithKeys, withPaylinkKeysHidden } from "./paylinkKeys.js"

// pnpm test src/services/paylink/donationRelay.test.ts

describe("donation relays", () => {
  it("makes one secret per donor, pot and counter, the same again after a restore", async () => {
    const msk = Fr.random()
    const pot = await AztecAddress.random()
    const first = donationRelaySecret(msk, pot, 0)
    expect(donationRelaySecret(msk, pot, 0).equals(first)).toBe(true)
    expect(donationRelaySecret(msk, pot, 1).equals(first)).toBe(false)
    expect(donationRelaySecret(msk, await AztecAddress.random(), 0).equals(first)).toBe(false)
    expect(donationRelaySecret(Fr.random(), pot, 0).equals(first)).toBe(false)
    expect(() => donationRelaySecret(msk, pot, -1)).toThrow(/counter/)
  })

  it("gives each secret its own relay of the DonationRelay class", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.donationRelay)
    const a = await deriveDonationRelay(Fr.random(), artifact)
    const b = await deriveDonationRelay(Fr.random(), artifact)
    expect(a.instance.address.equals(b.instance.address)).toBe(false)
    expect(
      a.instance.currentContractClassId.equals((await getContractClassFromArtifact(artifact)).id),
    ).toBe(true)
    expect(a.instance.publicKeys.equals(a.keys.publicKeys)).toBe(true)
  }, 60_000)

  it("keeps the pot out of the donor's accounts while the relay pays it, and back after", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.donationRelay)
    const { instance, keys } = await deriveDonationRelay(Fr.random(), artifact)
    const keyStore = {
      getAccounts: async () => [],
      hasAccount: async () => false,
    } as Record<string, unknown>
    const pxe = {
      getContractArtifact: async () => artifact,
      getContractInstance: async () => instance,
      addressStore: { addCompleteAddress: async () => true },
      keyStore,
    }
    const wallet = { pxe } as never
    await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial: keys })
    const has = () =>
      (keyStore.hasAccount as (a: AztecAddress) => Promise<boolean>)(instance.address)
    expect(await has()).toBe(true)
    expect(await withPaylinkKeysHidden(wallet, instance.address, has)).toBe(false)
    // A pot page re-reads the pot every few seconds, registering its keys again mid-send.
    const reRegistered = withPaylinkKeysHidden(wallet, instance.address, async () => {
      await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial: keys })
      return has()
    })
    expect(await reRegistered).toBe(false)
    expect(await has()).toBe(true)
    await expect(
      withPaylinkKeysHidden(wallet, instance.address, () =>
        Promise.reject(new Error("send failed")),
      ),
    ).rejects.toThrow("send failed")
    expect(await has()).toBe(true)
  })
})
