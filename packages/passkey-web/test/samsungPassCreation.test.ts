/** Samsung Pass at sign-up, over the fake ceremony: admitted only on the routes it was measured on. */
import { describe, expect, it } from "vitest"
import { bytesToHex } from "../src/ceremony/bytes.js"
import type { DevicePosture } from "../src/browser/devicePosture.js"
import { type PasskeyCreationOptions, runPasskeyCreation } from "../src/drivers.js"
import { parseUserAgent } from "../src/browser/userAgentInfo.js"
import { UnsupportedProviderError } from "../src/refusals/passkeyErrors.js"
import { SAMSUNG_PASS_CHROME_COPY } from "../src/refusals/refusalCopy.js"
import { SAMSUNG_PASS_AAGUID, providerNameFor } from "../src/rules/passkeyProviders.js"
import { FakePasskeyCeremony, type FakeCeremonyOptions } from "./support/fakePasskeyCeremony.js"

const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)"
const CHROME_ANDROID = parseUserAgent({
  userAgent: `${ANDROID} Chrome/155.0.0.0 Mobile Safari/537.36`,
  userAgentData: { platform: "Android", brands: [{ brand: "Google Chrome", version: "155" }] },
})
const SAMSUNG_INTERNET = parseUserAgent({
  userAgent: `${ANDROID} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`,
  userAgentData: {
    platform: "Android",
    brands: [{ brand: "Samsung Internet", version: "28.0" }],
  },
})
const PROVIDER_NAME = providerNameFor(SAMSUNG_PASS_AAGUID)

// As measured: no PRF at creation, and a QR read's `first` is the phone's `second`, as with the
// fake's 1Password.
const samsungPass = (over: FakeCeremonyOptions = {}): FakeCeremonyOptions => ({
  manager: "1password",
  aaguid: SAMSUNG_PASS_AAGUID,
  prfAtCreate: false,
  ...over,
})

function create(
  posture: DevicePosture,
  fake: FakeCeremonyOptions,
  extra: Pick<PasskeyCreationOptions, "userAgent" | "localCreation"> = {},
) {
  const ceremony = new FakePasskeyCeremony(fake)
  const run = runPasskeyCreation(ceremony, {
    posture,
    rpId: "localhost",
    rpName: "zk.money",
    userName: "@alice",
    challengeForChained: () => new Uint8Array(32).fill(9),
    ...(extra.localCreation ? { attachmentLabelTrusted: true } : {}),
    ...extra,
  })
  return { ceremony, run }
}

describe("Samsung Pass at sign-up", () => {
  it("phone in Chrome: binds second from the follow-up read", async () => {
    const { ceremony, run } = create("phone", samsungPass({ route: "local" }), {
      userAgent: CHROME_ANDROID,
    })
    const result = await run
    expect(result.slot).toBe("second")
    expect(result.chained).toBeDefined()
    const id = result.created.credentialId
    expect(bytesToHex(result.prfOutput)).toBe(bytesToHex(ceremony.prfFor(id, "second")))
  })

  it("laptop over QR: binds first", async () => {
    const { ceremony, run } = create("laptop", samsungPass({ route: "cross-device" }))
    const result = await run
    expect(result.slot).toBe("first")
    const id = result.created.credentialId
    expect(bytesToHex(result.prfOutput)).toBe(bytesToHex(ceremony.prfFor(id, "first")))
  })

  it("keeps the backup gate: a passkey that cannot be backed up is refused", async () => {
    for (const [posture, route, userAgent] of [
      ["phone", "local", CHROME_ANDROID],
      ["laptop", "cross-device", undefined],
    ] as const) {
      const { run } = create(posture, samsungPass({ route, backupEligible: false }), { userAgent })
      await expect(run).rejects.toThrow(
        expect.objectContaining({ name: "DeviceBoundPasskeyError" }),
      )
    }
  })

  it("is refused in any other phone browser before the follow-up read, pointing at Chrome", async () => {
    for (const userAgent of [SAMSUNG_INTERNET, undefined]) {
      const { ceremony, run } = create("phone", samsungPass({ route: "local" }), { userAgent })
      const err = await run.catch((e: unknown) => e)
      expect(err).toBeInstanceOf(UnsupportedProviderError)
      expect(err).toMatchObject({ providerName: PROVIDER_NAME, advice: SAMSUNG_PASS_CHROME_COPY })
      expect(ceremony.assertRequests).toHaveLength(0)
    }
  })

  it("is refused as a laptop's own passkey, without the phone's Chrome advice", async () => {
    const { run } = create("laptop", samsungPass({ route: "local" }), {
      localCreation: { managers: ["gpm", "1password"] },
    })
    const err = await run.catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UnsupportedProviderError)
    expect(err).toMatchObject({ providerName: PROVIDER_NAME })
    expect((err as UnsupportedProviderError).advice).toBeUndefined()
  })
})
