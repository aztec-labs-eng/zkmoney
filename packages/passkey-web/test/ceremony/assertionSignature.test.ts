import { expect, it } from "vitest"
import { compactAssertion, signatureMatchesKey } from "../../src/ceremony/assertionSignature.js"
import { FakePasskeyCeremony } from "../support/fakePasskeyCeremony.js"

const request = {
  rpId: "localhost",
  rpName: "zk.money",
  userName: "@alice",
  prfFirstSalt: new Uint8Array(32),
}

it("gives 64 bytes that verify under the credential's key and no other", async () => {
  const ceremony = new FakePasskeyCeremony()
  const created = await ceremony.create(request)
  const other = await new FakePasskeyCeremony().create(request)
  const signed = compactAssertion(
    await ceremony.assert({
      rpId: "localhost",
      challenge: new Uint8Array(32).fill(7),
      credentialIds: [created.credentialId],
    }),
  )
  expect(signed.signature).toHaveLength(64)
  expect(await signatureMatchesKey(signed, created.pubkey)).toBe(true)
  expect(await signatureMatchesKey(signed, other.pubkey)).toBe(false)
})
