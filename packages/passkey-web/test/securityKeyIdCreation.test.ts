/** A hardware wallet's key at sign-up, over the fake ceremony, when the browser reports its id. */
import { describe, expect, it } from "vitest"
import type { DevicePosture } from "../src/browser/devicePosture.js"
import { runPasskeyCreation } from "../src/drivers.js"
import { UnsupportedProviderError } from "../src/refusals/passkeyErrors.js"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "./support/fakePasskeyCeremony.js"

/** The id a Ledger Nano S Plus reported in Firefox, refused before Ledger's ids were admitted. */
const NANO_S_PLUS = "58b44d0b-0a7c-f33a-fd48-f7153c871352"
/** The one id Trezor's firmware reports, which Chromium zeros and Firefox keeps. */
const TREZOR = "d6d0bdc3-62ee-c4db-de8d-7a656e4a4487"
const UNLISTED_KEY = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"

// Firefox 153 or later keeps the key's own id; a key returns no PRF at creation.
const key = (aaguid: string, over: FakeCeremonyOptions = {}): FakeCeremonyOptions => ({
  route: "cross-device",
  manager: "security-key",
  transports: ["usb"],
  backupEligible: false,
  aaguid,
  prfAtCreate: false,
  ...over,
})

function create(posture: DevicePosture, fake: FakeCeremonyOptions) {
  const ceremony = new FakePasskeyCeremony(fake)
  const run = runPasskeyCreation(ceremony, {
    posture,
    rpId: "localhost",
    rpName: "zk.money",
    userName: "@alice",
    challengeForChained: () => new Uint8Array(32).fill(9),
  })
  return { ceremony, run }
}

describe("a hardware wallet's key that reports its id", () => {
  it.each([
    ["a Ledger", NANO_S_PLUS],
    ["a Trezor", TREZOR],
  ])("is admitted for %s, binding first through the chained assertion", async (_, aaguid) => {
    const { ceremony, run } = create("laptop", key(aaguid))
    const result = await run
    expect(result.securityKey).toBe(true)
    expect(result.slot).toBe("first")
    expect(result.created.aaguid).toBe(aaguid)
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("is refused when its id is neither measured nor zero", async () => {
    const { run } = create("laptop", key(UNLISTED_KEY))
    await expect(run).rejects.toBeInstanceOf(UnsupportedProviderError)
  })

  it("is asked for an unstored passkey on a laptop only: a phone still requires a stored one", async () => {
    const asked = async (posture: DevicePosture) => {
      const { ceremony, run } = create(posture, key(NANO_S_PLUS))
      await run
      return ceremony.creates[0]!.residentKey
    }
    expect(await asked("laptop")).toBe("preferred")
    expect(await asked("phone")).toBe("required")
  })
})
