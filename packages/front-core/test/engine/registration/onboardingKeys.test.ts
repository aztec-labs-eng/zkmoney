/** The keys a sponsored batch signs with, and whether they sign for an account. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AlphaAuthProvider, ObsidionAccount } from "@obsidion/sdk"
import {
  collectOnboardingKeys,
  sessionOwnsAccount,
} from "../../../src/engine/registration/onboardingKeys"

const provider = (byte: number) =>
  ({
    getPubkeys: async () => [Buffer.alloc(32, byte), Buffer.alloc(32, byte + 1)],
  } as unknown as AlphaAuthProvider)
const accountOf = (authProvider: AlphaAuthProvider) =>
  ({ getAuthProvider: () => authProvider } as unknown as ObsidionAccount)

class SessionChanged extends Error {}

/** A session whose auth holds `provider`'s keys, or none while locked. */
const sessionWith = (authProvider?: AlphaAuthProvider) => ({
  auth: {
    sessionKeys: async () => authProvider && { secretKey: new Fr(7n), authProvider },
  },
  page: { platform: { errors: { sessionChanged: () => new SessionChanged() } } },
})

describe("sessionOwnsAccount", () => {
  const own = provider(1)

  it("is true for the account the session's keys sign for", async () => {
    await expect(sessionOwnsAccount(sessionWith(own), accountOf(own))).resolves.toBe(true)
  })

  it("is false for another session's account, and while the session is locked", async () => {
    await expect(sessionOwnsAccount(sessionWith(own), accountOf(provider(3)))).resolves.toBe(false)
    await expect(sessionOwnsAccount(sessionWith(), accountOf(own))).resolves.toBe(false)
  })
})

describe("collectOnboardingKeys", () => {
  const own = provider(1)

  it("gathers the session's pair and its passkey's public key", async () => {
    const account = accountOf(own)
    const keys = await collectOnboardingKeys(sessionWith(own), account)
    expect(keys.account).toBe(account)
    expect(keys.authProvider).toBe(own)
    expect(keys.secretKey.equals(new Fr(7n))).toBe(true)
    expect(keys.pubkeyHex).toBe(`0x${"01".repeat(32)}${"02".repeat(32)}`)
  })

  it("refuses an account the session left with the front's own error", async () => {
    await expect(
      collectOnboardingKeys(sessionWith(own), accountOf(provider(3))),
    ).rejects.toBeInstanceOf(SessionChanged)
  })

  it("refuses a locked session", async () => {
    await expect(collectOnboardingKeys(sessionWith(), accountOf(own))).rejects.toMatchObject({
      code: "account.locked",
    })
  })
})
