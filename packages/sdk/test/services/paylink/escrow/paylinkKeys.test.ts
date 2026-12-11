import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  CompleteAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../../../src/obsidion/ObsidionWallet.js"
import {
  deriveDeterministicPaylinkKeys,
  deriveLegacyPaylinkKeys,
  findPaylinkKeysForDay,
  isPaylinkKeyAccount,
  registerPaylinkContractWithKeys,
} from "../../../../src/services/paylink/escrow/paylinkKeys.js"
import {
  LINK_SEED_BYTES,
  LinkKind,
  linkKeyFromSecret,
  linkSecret,
} from "../../../../src/services/paylink/link/linkLocator.js"

const MSK = Fr.fromString("0x1f2e3d4c5b6a798807162534435261708f9eadbccbdaeaf9081726354453627a")
const DAY = 20671
const N = 0
const DIRECT = DEFAULT_CONTRACTS.paylinkDirect
const EMAIL = DEFAULT_CONTRACTS.paylinkEmail

describe("deriveDeterministicPaylinkKeys", () => {
  it("gives every paylink its own secrets", async () => {
    const base = await deriveDeterministicPaylinkKeys(MSK, DAY, N, DIRECT)
    const nextSlot = await deriveDeterministicPaylinkKeys(MSK, DAY, N + 1, DIRECT)
    const nextDay = await deriveDeterministicPaylinkKeys(MSK, DAY + 1, N, DIRECT)
    const otherCreator = await deriveDeterministicPaylinkKeys(
      new Fr(MSK.toBigInt() + 1n),
      DAY,
      N,
      DIRECT,
    )
    const otherFlavor = await deriveDeterministicPaylinkKeys(MSK, DAY, N, EMAIL)

    for (const other of [nextSlot, nextDay, otherCreator, otherFlavor]) {
      expect(other.secretKey.toString()).not.toBe(base.secretKey.toString())
      expect(other.fallbackSecret!.toString()).not.toBe(base.fallbackSecret!.toString())
    }
  })

  it("rejects a day that isn't an epoch-day index", async () => {
    for (const bad of [Date.now(), Math.floor(Date.now() / 1000), 6082026, -1, 1.5]) {
      await expect(deriveDeterministicPaylinkKeys(MSK, bad, N, DIRECT)).rejects.toThrow(/epoch-day/)
    }
  })

  it("rejects a non-paylink flavor", async () => {
    await expect(
      deriveDeterministicPaylinkKeys(MSK, DAY, N, DEFAULT_CONTRACTS.claimFpc),
    ).rejects.toThrow(/unsupported paylink flavor/)
  })

  // A shared separator would hand the migration factor to anyone holding the link.
  it("separates the secret from the fallback secret", async () => {
    const { secretKey, fallbackSecret } = await deriveDeterministicPaylinkKeys(MSK, DAY, N, DIRECT)
    expect(secretKey.toString()).not.toBe(fallbackSecret!.toString())
  })
})

describe("short link seeds", () => {
  it("derives a slot's secret from its link key's seed", async () => {
    const keys = await deriveDeterministicPaylinkKeys(MSK, DAY, N, DIRECT)
    expect(keys.link!.seed).toHaveLength(LINK_SEED_BYTES)
    expect(keys.link!.seed).toEqual(linkKeyFromSecret(keys.link!.secretKey).seed)
    expect((await linkSecret(LinkKind.Paylink, keys.link!.seed)).equals(keys.secretKey)).toBe(true)
  })

  it("keeps the fallback secret off the seed", async () => {
    const seeded = await deriveDeterministicPaylinkKeys(MSK, DAY, N, DIRECT)
    const legacy = await deriveLegacyPaylinkKeys(MSK, DAY, N, DIRECT)
    expect(seeded.secretKey.equals(legacy.secretKey)).toBe(false)
    expect(seeded.fallbackSecret!.equals(legacy.fallbackSecret!)).toBe(true)
  })

  it("finds a slot's keys from either derivation's secret", async () => {
    for (const derive of [deriveDeterministicPaylinkKeys, deriveLegacyPaylinkKeys]) {
      const created = await derive(MSK, DAY, 5, EMAIL)
      const found = await findPaylinkKeysForDay(MSK, DAY, created.secretKey, EMAIL)
      expect(found?.publicKeys.equals(created.publicKeys)).toBe(true)
      expect(found?.nonce).toEqual({ day: DAY, n: 5 })
    }
  })
})

describe("isPaylinkKeyAccount", () => {
  it("tells a registered paylink escrow from the PXE's accounts, which list it too", async () => {
    const artifact = loadContractArtifact(
      JSON.parse(
        readFileSync(
          resolve(
            __dirname,
            "../../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
          ),
          "utf-8",
        ),
      ) as NoirCompiledContract,
    )
    const keyMaterial = await deriveDeterministicPaylinkKeys(MSK, DAY, N, DIRECT)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keyMaterial.publicKeys,
    })
    const account = (await CompleteAddress.fromSecretKeyAndPartialAddress(Fr.random(), Fr.random()))
      .address
    const unused = () => Promise.reject(new Error("unused"))
    const keyStore = {
      getAccounts: () => Promise.resolve([account]),
      hasAccount: unused,
      getMasterIncomingViewingSecretKey: unused,
      getAppOutgoingViewingSecretKey: unused,
      getMasterNullifierPublicKey: unused,
      getMasterIncomingViewingPublicKey: unused,
      getMasterOutgoingViewingPublicKey: unused,
      getMasterTaggingPublicKey: unused,
      getMasterSecretKey: unused,
      getKeyValidationRequest: unused,
      accountHasKey: unused,
    }
    const wallet = {
      pxe: {
        getContractArtifact: () => Promise.resolve(artifact),
        getContractInstance: () => Promise.resolve(instance),
        addressStore: { addCompleteAddress: () => Promise.resolve(true) },
        keyStore,
      },
    } as unknown as ObsidionWallet
    expect(isPaylinkKeyAccount(wallet, instance.address)).toBe(false)
    await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial })
    expect(await keyStore.getAccounts()).toContainEqual(instance.address)
    expect(isPaylinkKeyAccount(wallet, instance.address)).toBe(true)
    expect(isPaylinkKeyAccount(wallet, account)).toBe(false)
  })
})
