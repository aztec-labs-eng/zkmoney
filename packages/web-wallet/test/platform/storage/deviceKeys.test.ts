/** The device keys commit through the page's database: one fact per write, and nothing on failure. */
import { describe, expect, it } from "vitest"
import {
  NO_SESSION,
  readSessionTuple,
  writeSessionTuple,
} from "../../../src/platform/storage/activeStorage"
import {
  DEVICE_KEYS,
  deviceState,
  readDeviceState,
  saveSetting,
  writeDeviceKeys,
} from "../../../src/platform/storage/deviceKeys"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { testPage } from "../../support/page"

const deviceDb = testPage().database

const TUPLE = { storageId: "acct", credentialId: "cred", msk: "{}" }

describe("the session tuple", () => {
  it("commits its three keys in one transaction", async () => {
    await writeSessionTuple(deviceDb, NO_SESSION)
    const applied: string[][] = []
    testWalletDbs().onApply = async (_version, ops) => void applied.push(ops.map(([key]) => key))

    await writeSessionTuple(deviceDb, TUPLE)

    expect(applied).toEqual([[DEVICE_KEYS.storageId, DEVICE_KEYS.credentialId, DEVICE_KEYS.msk]])
    expect(readSessionTuple()).toEqual(TUPLE)
  })

  it("is left as it was when its write is rejected", async () => {
    await writeSessionTuple(deviceDb, TUPLE)
    testWalletDbs().onApply = async () => {
      throw new Error("disk full")
    }

    await expect(writeSessionTuple(deviceDb, NO_SESSION)).rejects.toBeInstanceOf(Error)

    expect(readSessionTuple()).toEqual(TUPLE)
  })
})

describe("the analytics question", () => {
  it("is unanswered until a consent is saved, a decline included", async () => {
    await writeDeviceKeys(deviceDb, { analyticsConsent: null })
    const device = deviceState(deviceDb)
    expect(device.get()).toMatchObject({ consentAsked: false, analyticsConsent: false })

    await saveSetting(deviceDb, "analyticsConsent", false)
    expect(device.get()).toMatchObject({ consentAsked: true, analyticsConsent: false })

    await saveSetting(deviceDb, "analyticsConsent", true)
    expect(device.get()).toMatchObject({ consentAsked: true, analyticsConsent: true })
  })

  it("reads a value of another type as the default, still answered", async () => {
    await walletStorage.commitItem(DEVICE_KEYS.analyticsConsent, '"yes"')
    expect(readDeviceState()).toMatchObject({ consentAsked: true, analyticsConsent: false })
  })
})
