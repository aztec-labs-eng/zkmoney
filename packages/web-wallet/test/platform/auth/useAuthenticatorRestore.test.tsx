import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  createAccountRecord,
  fixed,
  memoryBackend,
  openDatabase,
  service,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { beforeEach, describe, expect, it } from "vitest"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { testPage, committed } from "../../support/page"

const page = testPage()
const deviceDb = page.database

const ADDR = `0x${"0a".repeat(32)}`
const PUBKEY = "ab".repeat(64)
const CRED = "cred-1"

const h = { wallet: undefined as unknown }

const { bindWalletAuth } = await import("../../../src/platform/auth/useAuthenticator")
const { WebPasskeyIdentityMap } = await import("../../../src/platform/auth/WebPasskeyIdentityMap")
let accounts = createAccountRecord({ db: openDatabase(memoryBackend()), now: () => Date.now() })
const accountsOf = () => accounts
const { storageIdFromSecret, cachedMsk } = await import(
  "../../../src/platform/storage/activeStorage"
)

const msk = Fr.random()

async function seedSession() {
  const storageId = await storageIdFromSecret(new Uint8Array(msk.toBuffer()))
  await writeDeviceKeys(deviceDb, { storageId, credentialId: CRED })
  await writeDeviceKeys(deviceDb, {
    msk: JSON.stringify({ v: 1, storageId, credentialId: CRED, msk: msk.toString() }),
  })
  await new WebPasskeyIdentityMap(deviceDb, "localhost", () => Date.now()).upsert({
    credentialId: CRED,
    l2Address: ADDR,
    pubkey: PUBKEY,
    prfSlot: "first",
    isMskRoot: true,
  })
}

const seedAccount = () =>
  accounts.apply({
    type: "saved",
    completeAddress: `${ADDR}:complete`,
    signer: { credentialId: CRED, pubkey: PUBKEY },
  })

beforeEach(async () => {
  accounts = createAccountRecord({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  localStorage.clear()
  page.auth.clear()
  h.wallet = undefined
  await seedSession()
})

const render = async () =>
  bindWalletAuth(
    page.auth,
    h.wallet
      ? fixed("wallet", h.wallet as never)
      : service<[], ObsidionWallet>(
          "wallet",
          { from: [], retry: "manual" },
          () => new Promise<never>(() => {}),
        ),
    accountsOf,
  )

describe("bindWalletAuth and the cached key", () => {
  beforeEach(seedAccount)

  it("before the wallet exists nothing is injected and the read stays locked, cache kept", async () => {
    await render()
    expect(await page.auth.getSecretKey()).toBeUndefined()
    expect(cachedMsk(committed())).not.toBeNull()
  })

  it("with the wallet mounted, the first key read restores from the cache with no ceremony", async () => {
    h.wallet = {
      deriveAccountAddress: async (candidate: Fr, [pubkeyHex]: readonly string[]) => ({
        toString: () =>
          candidate.toString() === msk.toString() && pubkeyHex === PUBKEY ? ADDR : "0xother",
      }),
    }
    await render()
    expect((await page.auth.getSecretKey())?.toString()).toBe(msk.toString())
    expect(page.auth.isUnlocked()).toBe(true)
    expect(cachedMsk(committed())).not.toBeNull()
  })

  it("an address that exists only under another signing key drops the cache", async () => {
    h.wallet = {
      deriveAccountAddress: async (_candidate: Fr, [pubkeyHex]: readonly string[]) => ({
        toString: () => (pubkeyHex === "ff".repeat(64) ? ADDR : "0xother"),
      }),
    }
    await render()
    expect(await page.auth.getSecretKey()).toBeUndefined()
    expect(cachedMsk(committed())).toBeNull()
  })
})
