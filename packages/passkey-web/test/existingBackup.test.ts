/** The pick of a backup passkey the account already has, over the fake ceremony. */
import { describe, expect, it } from "vitest"
import { bytesToHex } from "../src/ceremony/bytes.js"
import { runExistingBackupAssertion } from "../src/drivers.js"
import { ExistingBackupRefusedError } from "../src/refusals/passkeyErrors.js"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "./support/fakePasskeyCeremony.js"

const RP_ID = "wallet.test"

/** An authenticator holding the sign-up passkey and its backup, which the next prompt answers with. */
async function holding(opts: FakeCeremonyOptions = {}) {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud", ...opts })
  const salts = { prfFirstSalt: new Uint8Array(32), prfSecondSalt: new Uint8Array(32) }
  const signUp = await ceremony.create({ rpId: RP_ID, rpName: "zk", userName: "cris", ...salts })
  const backup = await ceremony.create({ rpId: RP_ID, rpName: "zk", userName: "cris", ...salts })
  const otherAccount = await ceremony.create({
    rpId: RP_ID,
    rpName: "zk",
    userName: "dana",
    ...salts,
  })
  const pick = (credentialId: string) => {
    ceremony.opts.assertOverride = () => credentialId
  }
  const run = () =>
    runExistingBackupAssertion(ceremony, {
      rpId: RP_ID,
      signUpCredentialId: signUp.credentialId,
      tag: "cris",
      challenge: () => crypto.getRandomValues(new Uint8Array(32)),
    })
  return { ceremony, signUp, backup, otherAccount, pick, run }
}

describe("a backup passkey the account already has", () => {
  it("is read from the browser's whole list, its key settled by a second prompt held to it", async () => {
    const { ceremony, backup, pick, run } = await holding()
    pick(backup.credentialId)
    const picked = await run()
    expect(bytesToHex(picked.created.pubkey)).toBe(bytesToHex(backup.pubkey))
    expect(picked.created).toMatchObject({
      credentialId: backup.credentialId,
      userHandle: backup.userHandle,
    })
    expect(picked.prfOutput).toEqual(ceremony.prfFor(backup.credentialId, picked.slot))
    expect(picked.nonDiscoverable).toBeUndefined()
    expect(ceremony.asserts).toEqual([undefined, [backup.credentialId]])
  })

  it.each([
    ["a synced passkey", {}, { securityKey: false, backupEligible: true, transports: undefined }],
    [
      "a device-bound key from another device",
      { route: "cross-device", backupEligible: false },
      { securityKey: true, backupEligible: false },
    ],
  ] as const)(
    "keeps what its assertion says of %s, as a new backup's record would",
    async (_, opts, facts) => {
      const { backup, pick, run } = await holding(opts)
      pick(backup.credentialId)
      const picked = await run()
      expect({ securityKey: picked.securityKey, ...picked.created }).toMatchObject(facts)
      if (facts.securityKey) expect(picked.created.transports?.length).toBeGreaterThan(0)
    },
  )

  it("is never the sign-up passkey, which ends before a second prompt", async () => {
    const { ceremony, signUp, pick, run } = await holding()
    pick(signUp.credentialId)
    const refused = await run().catch((err: unknown) => err)
    expect(refused).toBeInstanceOf(ExistingBackupRefusedError)
    expect(refused).toMatchObject({ kind: "sign-up" })
    expect(ceremony.asserts).toHaveLength(1)
  })

  it("is never another account's passkey, so this account's key is never sealed to it", async () => {
    const { ceremony, otherAccount, pick, run } = await holding()
    pick(otherAccount.credentialId)
    const refused = await run().catch((err: unknown) => err)
    expect(refused).toBeInstanceOf(ExistingBackupRefusedError)
    expect(refused).toMatchObject({ kind: "other-account" })
    expect(ceremony.asserts).toHaveLength(1)
  })

  it("is refused when its handle names no account", async () => {
    const { ceremony, backup, pick, run } = await holding({ assertHandle: false })
    pick(backup.credentialId)
    await expect(run()).rejects.toMatchObject({ kind: "other-account" })
    expect(ceremony.asserts).toHaveLength(1)
  })

  it.each([
    ["no-prf", { prfAtAssert: false }],
    ["unverified", { userVerified: false }],
  ] as const)(
    "is refused as %s, in a pick's own terms, before a second prompt",
    async (kind, opts) => {
      const { ceremony, backup, pick, run } = await holding(opts)
      pick(backup.credentialId)
      const refused = await run().catch((err: unknown) => err)
      expect(refused).toBeInstanceOf(ExistingBackupRefusedError)
      expect(refused).toMatchObject({ kind })
      expect(ceremony.asserts).toHaveLength(1)
    },
  )
})
