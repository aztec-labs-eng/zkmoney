import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import { describe, expect, it } from "vitest"
import {
  MAX_ACCOUNT_MESSAGE_BYTES,
  openFirstMessage,
  sealFirstMessage,
} from "../../../src/services/noticeboard/accountMessages.js"

async function newAccount() {
  const secret = Fr.random()
  const complete = await CompleteAddress.fromSecretKeyAndPartialAddress(secret, Fr.random())
  return {
    getAddress: () => complete.address,
    getEncryptionSecret: async () =>
      computeAddressSecret(
        await complete.getPreaddress(),
        deriveMasterIncomingViewingSecretKey(secret),
      ),
  }
}

const bytes = new Uint8Array(MAX_ACCOUNT_MESSAGE_BYTES).fill(9)

describe("a first message", () => {
  it("opens for its recipient alone, and names its sender", async () => {
    const [alice, bob, carol] = [await newAccount(), await newAccount(), await newAccount()]
    const { payload } = await sealFirstMessage(alice, bob.getAddress(), bytes)

    const opened = await openFirstMessage(bob, payload)

    expect(opened?.from.equals(alice.getAddress())).toBe(true)
    expect(new Uint8Array(opened!.bytes)).toEqual(bytes)
    expect(await openFirstMessage(carol, payload)).toBeUndefined()
  })

  it("does not open when its writer names a sender whose key they do not hold", async () => {
    const [alice, bob, mallory] = [await newAccount(), await newAccount(), await newAccount()]
    const forged = { ...mallory, getAddress: alice.getAddress }

    const { payload } = await sealFirstMessage(forged, bob.getAddress(), bytes)

    expect(await openFirstMessage(bob, payload)).toBeUndefined()
  })

  it("does not open when any field of it changed", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const { payload } = await sealFirstMessage(alice, bob.getAddress(), bytes)

    for (const at of payload.keys()) {
      const changed = payload.map((field, i) => (i === at ? field.add(Fr.ONE) : field))
      expect(await openFirstMessage(bob, changed)).toBeUndefined()
    }
  })

  it("refuses a message that does not fit", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const tooLong = new Uint8Array(MAX_ACCOUNT_MESSAGE_BYTES + 1)

    await expect(sealFirstMessage(alice, bob.getAddress(), tooLong)).rejects.toThrow()
  })
})
