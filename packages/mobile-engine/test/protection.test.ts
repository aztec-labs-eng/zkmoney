import { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  credentialIdToMetadata,
  parseKeyMetadata,
  type InstalledPasskey,
} from "@obsidion/front-core/headless"
import { bytesToBase64Url } from "@obsidion/passkey-web"
import { backupKeyEntry } from "@obsidion/sdk"
import type { PasskeyByTagLookup } from "@obsidion/wallet-features/flows/onboarding/findPasskeyByTag"
import { bytesToHex, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { keptOf } from "../src/app/account"
import { answerFacts, protectionOf, type ProtectionSources } from "../src/app/protection"
import type { PhoneKeyHost } from "../src/platform/host"
import type { PasskeyAssertion, PhoneKeyState } from "../src/protocol"

const PASSKEY = "a1".repeat(64)
const OTHER = "b2".repeat(64)
/** The account's first passkey, beside the backup and the phone key. */
const FIRST = "d4".repeat(64)
const SYNCED = { manager: "iCloud Keychain", securityKey: false, deviceBound: false }

/** A credential id: `mark`, then bytes up to 16. */
const idOf = (mark: number[]) => new Uint8Array([...mark, ...Array(16 - mark.length).fill(7)])
const PHONE_ID = idOf([0x7a, 0x6b, 0x70, 0x6b])
const PASSKEY_ID = idOf([0x01, 0x02])

/** `OTHER` on the account, installed as a backup with `id`, as a sign-up or a later add installs it. */
function backupOf(id: Uint8Array): InstalledPasskey {
  const { metadata } = backupKeyEntry({
    pubkey: { x: `0x${OTHER.slice(0, 64)}`, y: `0x${OTHER.slice(64)}` },
    credentialId: bytesToHex(id),
    envelope: `0x${"0e".repeat(62)}`,
  } as never)
  return { pubkeyHex: OTHER, metadata, parsed: parseKeyMetadata(metadata) }
}

/** `OTHER` as the account's first passkey, which carries its raw credential id. */
function rootOf(id: Uint8Array): InstalledPasskey {
  const metadata = credentialIdToMetadata(bytesToBase64Url(id)) as Hex
  return { pubkeyHex: OTHER, metadata, parsed: parseKeyMetadata(metadata) }
}

const read = (key: InstalledPasskey): PasskeyByTagLookup => ({
  kind: "resolved",
  tag: "maya",
  account: "0x0000000000000000000000000000000000000001",
  l2Address: "0x02",
  keys: [{ ...rootOf(PASSKEY_ID), pubkeyHex: PASSKEY }, key],
  moreKeys: true,
})

/** This account's phone key slot, and another account's. */
const SLOT = "ab".repeat(16)
const ELSEWHERE = "cd".repeat(16)

/** A phone whose slots hold `slots`' keys, as this account sees it from `slot`. */
const phoneWith = (slots: Record<string, PhoneKeyState>, slot = SLOT) => ({
  host: {
    state: (named: string) => Promise.resolve(slots[named] ?? { state: "none" }),
  } as unknown as PhoneKeyHost,
  slot,
})

/** A phone that holds `state` in this account's slot. */
const phone = (state: PhoneKeyState) => phoneWith({ [SLOT]: state })

const sources = (over: Partial<ProtectionSources>): ProtectionSources => ({
  passkeys: [PASSKEY, OTHER],
  pubkeyHex: PASSKEY,
  passkey: SYNCED,
  phoneKey: phone({ state: "none" }),
  byTag: () => Promise.reject(new Error("the chain was not read")),
  ...over,
})

describe("an account's protection", () => {
  it.each<[string, Partial<ProtectionSources>, object]>([
    ["one key has no second", { passkeys: [PASSKEY] }, { passkey: SYNCED }],
    [
      "a backup's account has its first passkey beside it",
      { backup: true },
      { passkey: SYNCED, backup: true, second: "passkey" },
    ],
    [
      "this phone's phone key, which signs",
      { phoneKey: phone({ state: "ready", pubkey: OTHER.toUpperCase() }) },
      { passkey: SYNCED, second: "phoneKey" },
    ],
    [
      "this phone's phone key, after Face ID changed",
      { phoneKey: phone({ state: "invalidated", pubkey: OTHER }) },
      { passkey: SYNCED, second: "stopped" },
    ],
    [
      "this phone's key from before slots, which the account lists",
      { phoneKey: phoneWith({ "": { state: "ready", pubkey: OTHER } }) },
      { passkey: SYNCED, second: "phoneKey" },
    ],
    [
      "another phone's phone key, while another account's sits in its own slot here",
      {
        phoneKey: phoneWith({ [ELSEWHERE]: { state: "ready", pubkey: "c3".repeat(64) } }),
        byTag: () => Promise.resolve(read(backupOf(PHONE_ID))),
      },
      { passkey: SYNCED, second: "otherPhone" },
    ],
    [
      "another phone's phone key, by its credential id's mark",
      { byTag: () => Promise.resolve(read(backupOf(PHONE_ID))) },
      { passkey: SYNCED, second: "otherPhone" },
    ],
    [
      "a phone key, while this phone's didn't read",
      {
        phoneKey: {
          host: {
            state: () => Promise.reject(new Error("no reply")),
          } as unknown as PhoneKeyHost,
          slot: SLOT,
        },
        byTag: () => Promise.resolve(read(backupOf(PHONE_ID))),
      },
      { passkey: SYNCED, second: "unread" },
    ],
    [
      "a phone key, while the key from before slots didn't read",
      {
        phoneKey: {
          host: {
            state: (slot: string) =>
              slot ? Promise.resolve({ state: "none" }) : Promise.reject(new Error("no reply")),
          } as unknown as PhoneKeyHost,
          slot: SLOT,
        },
        byTag: () => Promise.resolve(read(backupOf(PHONE_ID))),
      },
      { passkey: SYNCED, second: "unread" },
    ],
    [
      "a phone key, on a phone that makes none",
      { phoneKey: undefined, byTag: () => Promise.resolve(read(backupOf(PHONE_ID))) },
      { passkey: SYNCED, second: "otherPhone" },
    ],
    [
      "a backup passkey",
      { byTag: () => Promise.resolve(read(backupOf(PASSKEY_ID))) },
      { passkey: SYNCED, second: "passkey" },
    ],
    [
      "a first passkey",
      { byTag: () => Promise.resolve(read(rootOf(PASSKEY_ID))) },
      { passkey: SYNCED, second: "passkey" },
    ],
    [
      "this phone's phone key, which logged in and rates no passkey",
      {
        passkey: undefined,
        byPhoneKey: true,
        phoneKey: phone({ state: "ready", pubkey: OTHER }),
      },
      { byPhoneKey: true, second: "phoneKey" },
    ],
    [
      "this phone's phone key, which logged in before Face ID changed",
      { byPhoneKey: true, phoneKey: phone({ state: "invalidated", pubkey: OTHER }) },
      { passkey: SYNCED, byPhoneKey: true, second: "stopped" },
    ],
    [
      "the phone key that logged in, not the first passkey, beside a backup",
      {
        passkeys: [FIRST, PASSKEY, OTHER],
        backup: true,
        byPhoneKey: true,
        phoneKey: phone({ state: "ready", pubkey: OTHER }),
      },
      { passkey: SYNCED, backup: true, byPhoneKey: true, second: "phoneKey" },
    ],
    ["a key the chain didn't read", {}, { passkey: SYNCED, second: "unread" }],
    [
      "a key the chain didn't list",
      { byTag: () => Promise.resolve({ kind: "notFound" }) },
      { passkey: SYNCED, second: "unread" },
    ],
    [
      "an older page's record, which rated no passkey",
      { passkey: undefined, passkeys: [PASSKEY] },
      {},
    ],
  ])("%s", async (_what, over, shown) => {
    expect(await protectionOf(sources(over))).toStrictEqual(shown)
  })
})

describe("a kept account's protection", () => {
  it.each<[string, Pick<ProtectionSources, "passkey" | "byPhoneKey">]>([
    ["the passkey", { passkey: SYNCED }],
    ["the phone key", { byPhoneKey: true }],
  ])("keeps that %s logged in, which a Face ID reopen reads", async (_key, loggedIn) => {
    const found = { msk: new Fr(7n), pubkeyHex: PASSKEY, passkeys: [PASSKEY, OTHER], ...loggedIn }
    const kept = keptOf(found, { address: "0x01", tag: "ada", credentialId: "id" })
    const phoneKey = phone({ state: "ready", pubkey: OTHER })
    expect(
      await protectionOf({ ...sources({ passkey: undefined, phoneKey }), ...kept }),
    ).toStrictEqual({ ...loggedIn, second: "phoneKey" })
  })
})

describe("two accounts' protection on one phone", () => {
  const SECOND = "c3".repeat(64)
  /** Each account's sources: its passkey and its phone key, in its own slot. */
  const accounts = (slots: Record<string, PhoneKeyState>) => [
    sources({ passkeys: [PASSKEY, OTHER], phoneKey: phoneWith(slots, SLOT) }),
    sources({ passkeys: [PASSKEY, SECOND], phoneKey: phoneWith(slots, ELSEWHERE) }),
  ]

  it("names each account's own phone key", async () => {
    const both = accounts({
      [SLOT]: { state: "ready", pubkey: OTHER },
      [ELSEWHERE]: { state: "ready", pubkey: SECOND },
    })
    for (const account of both)
      expect(await protectionOf(account)).toMatchObject({ second: "phoneKey" })
  })

  it("shows both stopped once a Face ID change stopped both", async () => {
    const both = accounts({
      [SLOT]: { state: "invalidated", pubkey: OTHER },
      [ELSEWHERE]: { state: "invalidated", pubkey: SECOND },
    })
    for (const account of both)
      expect(await protectionOf(account)).toMatchObject({ second: "stopped" })
  })
})

describe("a sign-in answer's passkey", () => {
  /** An answer from `attachment`, its backup-eligible flag set or not. */
  const answer = (attachment: "platform" | "cross-platform", backupEligible: boolean) =>
    ({
      attachment,
      authenticatorData: `${"00".repeat(32)}${backupEligible ? "1d" : "05"}00000000`,
    } as PasskeyAssertion)

  it.each<[string, PasskeyAssertion, object]>([
    [
      "a synced passkey on this phone",
      answer("platform", true),
      { securityKey: false, deviceBound: false },
    ],
    [
      "a passkey on this phone alone",
      answer("platform", false),
      { securityKey: false, deviceBound: true },
    ],
    ["a security key", answer("cross-platform", false), { securityKey: true, deviceBound: true }],
    [
      "a synced passkey from another phone, by QR code",
      answer("cross-platform", true),
      { securityKey: false, deviceBound: false },
    ],
  ])("%s", (_what, assertion, facts) => {
    expect(answerFacts(assertion)).toStrictEqual(facts)
  })
})
