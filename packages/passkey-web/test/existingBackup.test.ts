/** The pick of a backup passkey the account already has, over the fake ceremony. */
import { describe, expect, it } from "vitest"
import { bytesToHex } from "../src/ceremony/bytes.js"
import { runExistingBackupAssertion } from "../src/drivers.js"
import {
  BackupPasskeyRefusedError,
  SignUpPasskeyAsBackupError,
} from "../src/refusals/passkeyErrors.js"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "./support/fakePasskeyCeremony.js"

const RP_ID = "wallet.test"

/** An authenticator holding the sign-up passkey and its backup, which the next prompt answers with. */
async function holding(opts: FakeCeremonyOptions = {}) {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud", ...opts })
  const salts = { prfFirstSalt: new Uint8Array(32), prfSecondSalt: new Uint8Array(32) }
  const signUp = await ceremony.create({ rpId: RP_ID, rpName: "zk", userName: "cris", ...salts })
  const backup = await ceremony.create({ rpId: RP_ID, rpName: "zk", userName: "cris", ...salts })
  const pick = (credentialId: string) => {
    ceremony.opts.assertOverride = () => credentialId
  }
  const run = () =>
    runExistingBackupAssertion(ceremony, {
      rpId: RP_ID,
      signUpCredentialId: signUp.credentialId,
      challenge: () => crypto.getRandomValues(new Uint8Array(32)),
    })
  return { ceremony, signUp, backup, pick, run }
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

  it("is never the sign-up passkey, which ends before a second prompt", async () => {
    const { ceremony, signUp, pick, run } = await holding()
    pick(signUp.credentialId)
    await expect(run()).rejects.toBeInstanceOf(SignUpPasskeyAsBackupError)
    expect(ceremony.asserts).toHaveLength(1)
  })

  it.each([
    ["no-prf", { prfAtAssert: false }],
    ["unverified", { userVerified: false }],
  ] as const)(
    "is refused as %s, as a new backup is, before a second prompt",
    async (kind, opts) => {
      const { ceremony, backup, pick, run } = await holding(opts)
      pick(backup.credentialId)
      const refused = await run().catch((err: unknown) => err)
      expect(refused).toBeInstanceOf(BackupPasskeyRefusedError)
      expect(refused).toMatchObject({ kind })
      expect(ceremony.asserts).toHaveLength(1)
    },
  )
})
