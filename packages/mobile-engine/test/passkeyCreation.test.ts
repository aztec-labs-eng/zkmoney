import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  YUBIKEY_5_SERIES_NFC_AAGUID,
} from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  bytesToHex,
  decodeUserHandle,
  encodeUserHandle,
  hexToBytes,
  passkeyWritten,
} from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { createBackupPasskey, createPasskey, heldPasskey } from "../src/app/passkeyCreation"
import {
  isPasskeyUnverified,
  nativeCeremony,
  recordedCeremony,
} from "../src/platform/passkeyCeremony"
import type { PasskeyBackup } from "../src/protocol"
import {
  CREDENTIAL,
  FLAGS,
  PRF,
  X,
  Y,
  attestation,
  authenticatorData,
  read,
  registration,
} from "./support/passkeyAnswers"

const RP_ID = "dev.zk.money"
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"

/** The app as the page sees it: each sheet's reply, and the messages the page posted. */
function app(
  replies: { create?: unknown; read?: unknown; refuse?: string },
  backup?: PasskeyBackup,
) {
  const posted: { kind: string; body: Record<string, unknown> }[] = []
  const zkmEngine = {
    postMessage(message: unknown) {
      const { kind, body } = message as { kind: "create" | "read"; body: string }
      posted.push({ kind, body: JSON.parse(body) as Record<string, unknown> })
      if (replies.refuse) return Promise.reject(new Error(replies.refuse))
      return Promise.resolve(JSON.stringify(replies[kind] ?? null))
    },
  }
  return {
    posted,
    ceremony: nativeCeremony({ webkit: { messageHandlers: { zkmEngine } } }, backup)!,
  }
}

const create = (ceremony: Parameters<typeof createPasskey>[0], name = "ada") =>
  createPasskey(ceremony, { rpId: RP_ID, name, userAgent: IPHONE })

describe("creating a passkey through the app", () => {
  it("has no ceremony in a plain browser", () => {
    expect(nativeCeremony({})).toBeUndefined()
  })

  it.each([
    {
      name: "reads the PRF from the creation when iOS evaluated the salts",
      replies: { create: registration({ prfFirst: PRF.first, prfSecond: PRF.second }) },
      sheets: ["create"],
    },
    {
      name: "reads it from the new passkey alone when the creation gave none",
      replies: { create: registration(), read },
      sheets: ["create", "read"],
    },
  ])("$name", async ({ replies, sheets }) => {
    const { posted, ceremony } = app(replies)
    const made = await create(ceremony)
    // A phone's own passkey answers in the second slot.
    expect(made.slot).toBe("second")
    expect(bytesToHex(made.prfOutput)).toBe(PRF.second)
    expect(made.created.pubkey).toEqual(new Uint8Array([...X, ...Y]))
    expect(made.backupEligible).toBe(true)
    expect(posted.map((p) => p.kind)).toEqual(sheets)
    // The page sends the name and the handle it wrote, never a challenge or a salt.
    const [asked, ...rest] = posted
    expect(Object.keys(asked!.body).sort()).toEqual(["userHandle", "userName"])
    expect(decodeUserHandle(hexToBytes(asked!.body.userHandle as string))).toBe("ada")
    expect(made.created.userHandle).toEqual(hexToBytes(asked!.body.userHandle as string))
    for (const { body } of rest) expect(body).toEqual({ credentialId: CREDENTIAL })
  })

  it("makes it on a security key, which the app names by its transports, and reads it there", async () => {
    // A key's passkey can't be backed up, and this one evaluates no salts at creation.
    const flags = 0x01 | 0x04
    const { posted, ceremony } = app({
      create: registration({
        attachment: "cross-platform",
        transports: ["nfc"],
        attestationObject: attestation({
          flags: flags | 0x40,
          aaguid: YUBIKEY_5_SERIES_NFC_AAGUID,
        }),
      }),
      read: { ...read, attachment: "cross-platform", authenticatorData: authenticatorData(flags) },
    })
    const made = await create(ceremony)
    expect(made.securityKey).toBe(true)
    expect(made.backupEligible).toBe(false)
    // Another device's passkey answers in the first slot.
    expect(made.slot).toBe("first")
    expect(bytesToHex(made.prfOutput)).toBe(PRF.first)
    expect(posted.map((p) => p.kind)).toEqual(["create", "read"])
  })

  it("refuses another device's passkey that names no key's transports, and says it was made", async () => {
    const answer = registration({ attachment: "cross-platform", prfFirst: PRF.first })
    const failed = await create(app({ create: answer }).ceremony).catch((e: unknown) => e)
    expect(failed).toMatchObject({ code: "passkey.localPasskeyRequired" })
    expect(passkeyWritten(failed)).toBe(true)
  })

  it.each([
    { name: "a closed sheet ends the creation", replies: {}, code: "aborted" },
    {
      name: "the app's refusal keeps its words",
      replies: { refuse: "no sign-up" },
      code: "invariant",
    },
  ])("$name", async ({ replies, code }) => {
    const failed = await create(app(replies).ceremony).catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(WalletError)
    expect((failed as WalletError).code).toBe(code)
  })

  it("ends the creation as the app's refusal when iOS has not verified the passkey domain, with no passkey made", async () => {
    const { posted, ceremony } = app({ create: { refused: "unverified" } })
    const failed = await create(ceremony).catch((e: unknown) => e)
    expect(isPasskeyUnverified(failed)).toBe(true)
    expect(failed).toMatchObject({ code: "invariant" })
    expect(passkeyWritten(failed)).toBe(false)
    expect(posted.map((p) => p.kind)).toEqual(["create"])
  })

  it("ends the creation as the app's refusal on a phone with no screen lock, with no passkey made", async () => {
    const { posted, ceremony } = app({ create: { refused: "noScreenLock" } })
    const failed = await create(ceremony).catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(WalletError)
    expect((failed as WalletError).code).toBe("passkey.noScreenLock")
    expect(passkeyWritten(failed)).toBe(false)
    expect(posted.map((p) => p.kind)).toEqual(["create"])
  })

  it.each([
    {
      name: "a key of another curve",
      answer: registration({ attestationObject: attestation({ curve: 2 }) }),
    },
    {
      name: "an attestation with no key",
      answer: registration({ attestationObject: attestation({ flags: FLAGS }) }),
    },
  ])("refuses $name, and says a passkey was made", async ({ answer }) => {
    const failed = await create(app({ create: answer }).ceremony).catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(WalletError)
    expect(passkeyWritten(failed)).toBe(true)
  })

  it("refuses a passkey whose creation and read both gave no PRF", async () => {
    const { prfFirst: _first, prfSecond: _second, ...bare } = read
    const failed = await create(app({ create: registration(), read: bare }).ceremony).catch(
      (e: unknown) => e,
    )
    expect(failed).toMatchObject({ code: "passkey.noPrf" })
    expect(passkeyWritten(failed)).toBe(true)
  })

  it("asks the app to read no passkey but the one just created", async () => {
    const { posted, ceremony } = app({ read })
    const asked = ceremony.assert({
      rpId: RP_ID,
      challenge: new Uint8Array(32),
      credentialIds: ["a", "b"],
    })
    await expect(asked).rejects.toBeInstanceOf(WalletError)
    expect(posted).toEqual([])
  })

  it("replays a recorded creation as the app's", async () => {
    const userHandle = bytesToHex(encodeUserHandle("ada"))
    const made = await create(recordedCeremony({ userHandle, created: registration(), read }))
    expect(bytesToHex(made.prfOutput)).toBe(PRF.second)
    expect(bytesToHex(made.created.userHandle)).toBe(userHandle)
  })
})

describe("creating a backup passkey through the app", () => {
  /** The sign-up passkey's id the creation excludes, and where the person picked. */
  const BACKUP: PasskeyBackup = { exclude: "bmV3", where: "manager" }
  const backup = (ceremony: Parameters<typeof createPasskey>[0], signUpAaguid = GPM_AAGUID) =>
    createBackupPasskey(ceremony, {
      rpId: RP_ID,
      name: "ada",
      userAgent: IPHONE,
      signUpAaguid,
      where: BACKUP.where,
    })

  it("asks the app for a passkey outside the excluded one, and reads its PRF", async () => {
    const { posted, ceremony } = app({ create: registration(), read }, BACKUP)
    const made = await backup(ceremony)
    expect(made.prfOutput).toHaveLength(32)
    expect(made.created.backupEligible).toBe(true)
    expect(posted.map((p) => p.kind)).toEqual(["create", "read"])
    expect(posted[0]!.body.backup).toEqual(BACKUP)
  })

  it("keeps the transports that tell a security key, for a backup as for a sign-up", async () => {
    const replies = { create: registration({ attachment: "cross-platform", transports: ["usb"] }) }
    const salt = new Uint8Array(32)
    const request = { rpId: RP_ID, rpName: "zk.money", userName: "ada", prfFirstSalt: salt }
    const made = await app(replies, BACKUP).ceremony.create(request)
    expect(made.transports).toEqual(["usb"])
    expect((await app(replies).ceremony.create(request)).transports).toEqual(["usb"])
  })

  it.each([
    {
      name: "the app answers that the manager holds the excluded passkey",
      replies: { create: { refused: "excluded" } },
      signUpAaguid: GPM_AAGUID,
    },
    {
      name: "the sign-up passkey's manager made it",
      replies: { create: registration(), read },
      signUpAaguid: APPLE_ICLOUD_AAGUID,
    },
  ])("refuses it as in the same manager when $name", async ({ replies, signUpAaguid }) => {
    const failed = await backup(app(replies, BACKUP).ceremony, signUpAaguid).catch(
      (e: unknown) => e,
    )
    expect(failed).toBeInstanceOf(WalletError)
    expect(failed).toMatchObject({ code: "passkey.backupRefused", data: { kind: "same-manager" } })
  })

  it("fails as unverified when iOS has not verified the passkey domain", async () => {
    const ceremony = app({ create: { refused: "unverified" } }, BACKUP).ceremony
    const failed = await backup(ceremony).catch((e: unknown) => e)
    expect(isPasskeyUnverified(failed)).toBe(true)
  })
})

describe("the held passkey", () => {
  it("goes to one account only", async () => {
    const held = heldPasskey()
    const made = await create(app({ create: registration({ prfSecond: PRF.second }) }).ceremony)
    held.hold(made)
    expect(held.take()).toBe(made)
    expect(held.take()).toBeUndefined()
  })
})
