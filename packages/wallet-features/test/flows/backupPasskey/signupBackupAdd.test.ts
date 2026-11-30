// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  memoryBackend,
  openDatabase,
  TICKET_SIGNUP_PREFIX,
  type OnboardingKeys,
  type StoredRecoveryMetadata,
  type Write,
} from "@obsidion/front-core/headless"
import { BackupCredentialIdLengthError, type ObsidionAccount } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import type { RerootSession } from "../../../src/flows/backupPasskey/backupFlowDeps"
import { addSignupBackup } from "../../../src/flows/backupPasskey/signupBackupAdd"

const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const ONE_KEY = word(0x1a)
const TWO_KEY = word(0x2b)
const ROOT = "aa".repeat(64)
const ROOT_CREDENTIAL = "root-credential"
const RP_ID = "wallet.test"
const TICKET = "ticket-1"
const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

const recordKey = (credentialId: string) => `records/${credentialId}`

/**
 * A sign-up session over an in-memory database: the auth service stages each record under its
 * credential, and the saved account under the session's namespace. The wallet stubs the two-key
 * address and account at the boundary.
 */
function harness(opts: { credentialIdBytes?: number; signOutDuringWrite?: boolean } = {}) {
  const database = openDatabase(memoryBackend())
  const commits: string[][] = []
  database.onCommit((ops) => void commits.push(ops.map(([key]) => key)))
  const held = { session: true }
  const committed: number[] = []
  const twoKey = {
    getAddress: () => ({ toString: () => TWO_KEY }),
    getCompleteAddress: () => ({ toString: () => TWO_KEY }),
  } as unknown as ObsidionAccount
  const handed = { handedOff: TWO_KEY }
  const backupCredential = base64Url(new Uint8Array(opts.credentialIdBytes ?? 32).fill(0xcc))
  const session = {
    database,
    device: { get: () => ({ credentialId: ROOT_CREDENTIAL }) },
    wallet: {
      ready: async () => ({
        deriveAccountAddress: async (_key: Fr, set: readonly string[]) =>
          set.length === 2 ? TWO_KEY : ONE_KEY,
        createObsidionAccount: async () => twoKey,
      }),
    },
    auth: {
      accountRecord: async () => ({
        credentialId: ROOT_CREDENTIAL,
        l2Address: ONE_KEY,
        pubkey: ROOT,
        isMskRoot: true,
        prfSlot: "first",
        authenticatorType: "platform",
      }),
      holdsSession: () => () => held.session,
      providerFor: () => ({}),
      stageRecoveryMetadata: async (w: Write, records: readonly StoredRecoveryMetadata[]) => {
        for (const record of records) w.put(recordKey(record.credentialId), JSON.stringify(record))
      },
      recordLearned: async () => {},
      commitSecret: async () => {
        committed.push(commits.length)
        return 1
      },
      sessionHeld: () => true,
    },
    page: {
      config: { rpId: RP_ID },
      chain: { oxideEnv: { read: async () => ({ env: { factory: `0x${"22".repeat(20)}` } }) } },
      platform: {
        passkey: { base64Url },
        session: {
          activeNamespace: () => ({ prefix: "acct/" }),
          signedInAccount: () => ({
            ready: Promise.resolve(),
            apply: async (event: unknown, w: Write) => {
              w.put("account", JSON.stringify(event))
              if (opts.signOutDuringWrite) held.session = false
            },
          }),
          handOff: () => handed,
        },
      },
    },
  } as unknown as RerootSession
  const keys = {
    secretKey: new Fr(7n),
    pubkeyHex: `0x${ROOT}`,
    account: { getAddress: () => ({ toString: () => ONE_KEY }) },
  } as unknown as OnboardingKeys
  const add = () =>
    addSignupBackup({
      session,
      keys,
      tag: "alice",
      ticketId: TICKET,
      signal: new AbortController().signal,
      create: (save) =>
        save({
          created: {
            credentialId: backupCredential,
            pubkey: new Uint8Array(64).fill(0xbb),
            userHandle: new Uint8Array([1, 2, 3]),
            transports: ["internal"],
          },
          slot: "first",
          prfOutput: new Uint8Array(32).fill(1),
          securityKey: false,
        } satisfies BackupKeyCreation),
      credentialIdBytes: (id) => new Uint8Array(Buffer.from(id, "base64url")),
    })
  return { add, database, commits, committed, handed, twoKey, backupCredential }
}

describe("a sign-up's backup passkey", () => {
  it("saves both records, the moved account and the ticket's binding in one write, then commits the signer", async () => {
    const h = harness()
    const added = await h.add()

    expect(added.account).toBe(h.twoKey)
    expect(added.session).toBe(h.handed)
    expect(h.commits).toEqual([
      expect.arrayContaining([
        recordKey(ROOT_CREDENTIAL),
        recordKey(h.backupCredential),
        "acct/account",
        `${TICKET_SIGNUP_PREFIX}${RP_ID}:${TICKET}`,
      ]),
    ])
    expect(h.committed).toEqual([1])
    const backup = JSON.parse((await h.database.get(recordKey(h.backupCredential)))!)
    expect(backup).toMatchObject({ l2Address: TWO_KEY, passkeySet: [ROOT, "bb".repeat(64)] })
    expect(
      JSON.parse((await h.database.get(`${TICKET_SIGNUP_PREFIX}${RP_ID}:${TICKET}`))!),
    ).toEqual({ credentialId: ROOT_CREDENTIAL, l2Address: TWO_KEY, tag: "alice" })
  })

  it("saves nothing and commits no signer once a sign-out lands during the write", async () => {
    const h = harness({ signOutDuringWrite: true })
    await expect(h.add()).rejects.toMatchObject({ code: "aborted" })
    expect(h.commits).toEqual([])
    expect(h.committed).toEqual([])
  })

  it("refuses a credential id no backup key can carry before anything is written", async () => {
    const h = harness({ credentialIdBytes: 129 })
    await expect(h.add()).rejects.toBeInstanceOf(BackupCredentialIdLengthError)
    expect(h.commits).toEqual([])
    expect(h.committed).toEqual([])
  })
})
