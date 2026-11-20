// @vitest-environment node
/**
 * The account's passkeys, read from L1 through the front's ports: each key labeled by its
 * metadata, the session's key marked, at most eight listed, and no list before registration.
 */
import { createPace } from "@obsidion/core/cadence"
import { passkeyMetadata } from "@oxide/oxide-client/add_passkey.js"
import type { AuthKeyEntry } from "@oxide/l1-contracts"
import { hexToBytes, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { queries, type QueryState } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"
import {
  accountKeys,
  selectKeyList,
  type AccountKeys,
  type AccountKeysPorts,
} from "../../src/oxide/accountKeys"
import type { OxideIdentityOutcome } from "../../src/oxide/oxideIdentityGeneration"
import { credentialIdToMetadata } from "../../src/oxide/oxideWebAuthn"
import { sealMasterKey } from "../../src/oxide/passkeyEnvelope"

const L2 = `0x${"22".repeat(32)}`
const OWNER: Address = "0x00000000000000000000000000000000000000aa"
const SIGN_UP_ID = "c2lnbi11cC1wYXNza2V5LWlk"
const BACKUP_ID = "YmFja3VwLXBhc3NrZXktaWQ"

/** A distinct 64-byte key per seed. */
const pubkey = (seed: number) => seed.toString(16).padStart(2, "0").repeat(64)
const entry = (seed: number, metadata: Hex): AuthKeyEntry => ({
  key: { qx: `0x${pubkey(seed).slice(0, 64)}`, qy: `0x${pubkey(seed).slice(64)}` },
  metadata,
})

const verified: OxideIdentityOutcome = {
  kind: "verified",
  identity: { account: OWNER, nameHash: `0x${"00".repeat(32)}`, generations: [] },
}

/** The key read of an account whose keys are `keys`, over a query of its own. */
function read(opts: {
  identity?: OxideIdentityOutcome | Error
  keys?: readonly AuthKeyEntry[] | Error
  authKeyCount?: number
  session?: string
  providers?: Record<string, string>
}) {
  const ports: AccountKeysPorts = {
    identity: async () => {
      if (opts.identity instanceof Error) throw opts.identity
      return opts.identity ?? verified
    },
    reader: {
      readAuthKeysCounted: async (account, max) => {
        if (account !== OWNER) throw new Error(`no keys on ${account}`)
        if (opts.keys instanceof Error) throw opts.keys
        const entries = (opts.keys ?? []).slice(0, max)
        return { entries, authKeyCount: opts.authKeyCount ?? entries.length }
      },
    },
    sessionPubkey: async () => opts.session ?? pubkey(1),
    providerFor: (pubkeyHex) => opts.providers?.[pubkeyHex],
  }
  const query = queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  })
  return accountKeys(query, ports)(L2)
}

const backupMetadata = async () => {
  const envelope = await sealMasterKey({
    masterKey: hexToBytes(`0x${"ab".repeat(32)}`),
    prfOutput: hexToBytes(`0x${"c1".repeat(32)}`),
    slot: "second",
    account: OWNER,
    credentialId: BACKUP_ID,
  })
  return passkeyMetadata(
    credentialIdToMetadata(BACKUP_ID),
    `0x${Buffer.from(envelope).toString("hex")}`,
  )
}

describe("accountKeys", () => {
  it("lists each key by its role, marks the session's and names the managers this device knows", async () => {
    const keys = [
      entry(1, credentialIdToMetadata(SIGN_UP_ID)),
      entry(2, await backupMetadata()),
      // Oxide's prefix with an envelope no opener accepts.
      entry(3, passkeyMetadata(credentialIdToMetadata(BACKUP_ID), `0x${"ee".repeat(62)}`)),
      entry(4, `0x${"07".repeat(8)}`),
    ]
    const out = await read({
      keys,
      session: pubkey(2),
      providers: { [pubkey(1)]: "iCloud Keychain" },
    }).read()

    expect(out).toEqual({
      rows: [
        { pubkeyHex: pubkey(1), role: "sign-up", signsHere: false, provider: "iCloud Keychain" },
        { pubkeyHex: pubkey(2), role: "backup", signsHere: true },
        { pubkeyHex: pubkey(3), role: "unknown", signsHere: false },
        { pubkeyHex: pubkey(4), role: "unknown", signsHere: false },
      ],
      authKeyCount: 4,
      owner: OWNER,
      session: pubkey(2),
    })
  })

  it("lists the first eight keys of a larger account with its full count", async () => {
    const keys = Array.from({ length: 11 }, (_, i) =>
      entry(i + 1, credentialIdToMetadata(SIGN_UP_ID)),
    )
    const out = await read({ keys, authKeyCount: 11 }).read()

    expect(out).not.toBe("unverified")
    if (out === "unverified") return
    expect(out.rows.map((row) => row.pubkeyHex)).toEqual(
      keys.slice(0, 8).map((_, i) => pubkey(i + 1)),
    )
    expect(out.authKeyCount).toBe(11)
  })

  it.each<OxideIdentityOutcome>([{ kind: "none" }, { kind: "unverified", accounts: [OWNER] }])(
    "is unverified, with no key read, while the address holds no registered account ($kind)",
    async (identity) => {
      expect(await read({ identity, keys: new Error("read before registration") }).read()).toBe(
        "unverified",
      )
    },
  )

  it.each<[string, Parameters<typeof read>[0]]>([
    ["a catalog that could not conclude", { identity: { kind: "inconclusive" } }],
    ["a rollup with no generation", { identity: { kind: "no-generation" } }],
    ["an identity read that failed", { identity: new Error("rpc down") }],
    ["a key read that failed", { keys: new Error("rpc down") }],
  ])("fails, so the sheet offers a retry, on %s", async (_, opts) => {
    const keys = read(opts)
    await expect(keys.read()).rejects.toThrow()
    expect(keys.get().status).toBe("failed")
  })
})

describe("selectKeyList", () => {
  const listed: AccountKeys = { rows: [], authKeyCount: 1, owner: OWNER, session: pubkey(1) }
  const ready = (over: Partial<Extract<QueryState<AccountKeys>, { status: "ready" }>> = {}) =>
    ({ status: "ready", value: listed, refreshing: false, ...over } as const)

  it.each<[string, QueryState<AccountKeys | "unverified">, ReturnType<typeof selectKeyList>]>([
    ["a first read", { status: "pending" }, { keys: undefined, refreshing: false }],
    ["a read that landed", ready(), { keys: listed, refreshing: false }],
    ["a list read again", ready({ refreshing: true }), { keys: listed, refreshing: true }],
    [
      "an address with no registered account",
      { status: "ready", value: "unverified", refreshing: false },
      { keys: "unverified", refreshing: false },
    ],
    [
      "a failed read",
      { status: "failed", error: new Error("rpc") },
      { keys: "unreadable", refreshing: false },
    ],
    [
      "a failed re-read",
      ready({ error: new Error("rpc") }),
      { keys: "unreadable", refreshing: false },
    ],
    [
      "a retry of a failed re-read",
      ready({ error: new Error("rpc"), refreshing: true }),
      { keys: undefined, refreshing: false },
    ],
  ])("shows %s", (_, state, shown) => {
    expect(selectKeyList(state)).toEqual(shown)
  })

  it("shows the read out until the state a retry waits on is replaced", () => {
    const failed: QueryState<AccountKeys> = { status: "failed", error: new Error("rpc") }
    expect(selectKeyList(failed, failed).keys).toBeUndefined()
    expect(selectKeyList(ready(), failed).keys).toBe(listed)
  })
})
