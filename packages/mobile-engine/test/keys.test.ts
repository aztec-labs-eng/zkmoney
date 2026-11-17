// The Passkeys sheet's slice over the account's key read, and the read the page wires over the
// passkey that signed in and an Ethereum that exists only in this file.
import { createHash, randomBytes } from "node:crypto"
import { createPace } from "@obsidion/core/cadence"
import { GPM_AAGUID } from "@obsidion/core/constants"
import {
  credentialIdToMetadata,
  deriveBootstrapKey,
  memoryStore,
  queries,
  type AccountKeys,
  type OxideIdentityDeps,
  type OxideL1Reader,
} from "@obsidion/front-core"
import { providerNameFor } from "@obsidion/passkey-web"
import { deriveMskFromPrfOutput, predictAccountAddressLocally } from "@obsidion/sdk"
import { getContractAddress, namehash, type Address, type Hex } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Engine } from "../src/app/engine"
import { openAccountKeys, type AccountKeysEntry } from "../src/app/keys"
import type { SignedIn } from "../src/app/signIn"
import type { EngineState } from "../src/protocol"
import { account, holding, keyReads, running, SIGN_IN } from "./harness"

const sha = (seed: string) => createHash("sha256").update(seed).digest("hex")
const address = (seed: string) => `0x${sha(seed).slice(0, 40)}` as Address

const REGISTRY = address("registry")
const FACTORY = address("factory")
const ROLLUP = "7"
const L2 = `0x${"1f".repeat(32)}`
const MSK = deriveMskFromPrfOutput(randomBytes(32))
const OWNER = predictAccountAddressLocally(FACTORY, deriveBootstrapKey(MSK).address)
/** The passkey the account signed up with, and a key neither layout names. */
const OWN = sha("own x") + sha("own y")
const OTHER = sha("other x") + sha("other y")
const CREDENTIAL = randomBytes(16).toString("base64url")

const signedIn = (over: Partial<SignedIn> = {}): SignedIn => ({
  msk: MSK,
  address: L2,
  pubkeyHex: OWN,
  credentialId: CREDENTIAL,
  passkeys: [OWN, OTHER],
  role: "sign-up",
  backupEligible: true,
  ...over,
})

/** Ethereum, where the account at L2 lists both keys; `recorded: false` drops its L2 record. */
function ethereum({ recorded = true } = {}) {
  const owns = (a: Address) => a.toLowerCase() === OWNER.toLowerCase()
  const entries = [
    {
      key: { qx: `0x${OWN.slice(0, 64)}` as Hex, qy: `0x${OWN.slice(64)}` as Hex },
      metadata: credentialIdToMetadata(CREDENTIAL),
    },
    {
      key: { qx: `0x${OTHER.slice(0, 64)}` as Hex, qy: `0x${OTHER.slice(64)}` as Hex },
      metadata: "0xab" as Hex,
    },
  ]
  const reader = {
    readNamePortalRegistry: async () => REGISTRY,
    readFactoryImplementation: async (factory: Address) =>
      getContractAddress({ from: factory, nonce: 1n }),
    readNameOf: async (_registry: Address, a: Address) =>
      owns(a) ? namehash("ada.zk.test") : `0x${"00".repeat(32)}`,
    readAccountMetadataRegistry: async () => address("metadata registry"),
    readUserRecord: async (_registry: Address, a: Address) =>
      recorded && owns(a) ? { rollupVersion: BigInt(ROLLUP), l2Address: L2 } : null,
    readAuthKeysCounted: async (a: Address, max: number) => ({
      entries: owns(a) ? entries.slice(0, max) : [],
      authKeyCount: owns(a) ? entries.length : 0,
    }),
  } as unknown as OxideL1Reader
  const generations: OxideIdentityDeps = {
    reader,
    registry: REGISTRY,
    rollupVersion: ROLLUP,
    catalog: [
      {
        fpcAddress: address("fpc"),
        accountFactory: FACTORY,
        namePortal: address("name portal"),
        rollupVersion: ROLLUP,
      },
    ],
  }
  return { generations: async () => generations, reader }
}

const read = (found: SignedIn, chain = ethereum()) =>
  openAccountKeys({
    query: queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
    address: L2,
    found,
    ...chain,
  }).read()

describe("openAccountKeys", () => {
  it("lists each key by its role, marks the one that signed in and names the manager this launch made it with", async () => {
    expect(await read(signedIn({ aaguid: GPM_AAGUID }))).toEqual({
      rows: [
        { pubkeyHex: OWN, role: "sign-up", signsHere: true, provider: providerNameFor(GPM_AAGUID) },
        { pubkeyHex: OTHER, role: "unknown", signsHere: false },
      ],
      authKeyCount: 2,
      owner: OWNER,
      session: OWN,
    })
  })

  it("marks the key a sign-in answered with, and names no manager its answer didn't report", async () => {
    const keys = (await read(signedIn({ pubkeyHex: OTHER, role: "backup" }))) as AccountKeys
    expect(keys.rows).toEqual([
      { pubkeyHex: OWN, role: "sign-up", signsHere: false },
      { pubkeyHex: OTHER, role: "unknown", signsHere: true },
    ])
  })

  it("is unverified while Ethereum holds no record of the account", async () => {
    expect(await read(signedIn(), ethereum({ recorded: false }))).toBe("unverified")
  })
})

const LISTED: AccountKeys = {
  rows: [{ pubkeyHex: OWN, role: "sign-up", signsHere: true }],
  authKeyCount: 9,
  owner: OWNER,
  session: OWN,
}
const READY = { status: "ready", rows: LISTED.rows, count: 9 }

/** A load the test answers when it chooses. */
function later() {
  let answer!: (keys: AccountKeys) => void
  const promise = new Promise<AccountKeys>((resolve) => (answer = resolve))
  return { promise, answer }
}

let open: { engine: Engine; stop: () => void } | undefined
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
})

async function signedInWith(keys: AccountKeysEntry) {
  const page = (open = running(holding(account({ keys }))))
  await page.settled()
  await page.request("signIn", SIGN_IN)
  await vi.waitFor(() => expect(page.balance()).toBeDefined())
  return page
}
const keysIn = (states: EngineState[]) =>
  states.flatMap((state) => (state.account?.keys ? [state.account.keys] : []))
const ask = (page: { request(method: string, params: string): Promise<unknown> }) =>
  page.request("keysAction", '{"action":"read"}')

describe("engine keys", () => {
  it("adds the keys to the account once the sheet asks, and reads nothing before", async () => {
    const { entry, loads } = keyReads(LISTED)
    const page = await signedInWith(entry)
    expect(page.states.at(-1)?.account).not.toHaveProperty("keys")
    expect(loads()).toBe(0)
    expect(await ask(page)).toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.keys).toEqual(READY))
    expect(keysIn(page.states)).toEqual([{ status: "loading" }, READY])
  })

  it("keeps the list on screen, marked refreshing, while each ask reads it again", async () => {
    const next = later()
    const { entry, loads } = keyReads(LISTED, next.promise)
    const page = await signedInWith(entry)
    await ask(page)
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.keys).toEqual(READY))
    await ask(page)
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.keys).toEqual({ ...READY, refreshing: true }),
    )
    next.answer({ ...LISTED, authKeyCount: 10 })
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.keys).toEqual({ ...READY, count: 10 }),
    )
    expect(loads()).toBe(2)
  })

  it("shows a failed read as unreadable, and Try again as loading until the next read lands", async () => {
    const next = later()
    const { entry } = keyReads(new Error("rpc down"), next.promise)
    const page = await signedInWith(entry)
    await ask(page)
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.keys).toEqual({ status: "unreadable" }),
    )
    await ask(page)
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.keys).toEqual({ status: "loading" }))
    next.answer(LISTED)
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.keys).toEqual(READY))
  })

  it("says the account is unverified while no registered account is at its address", async () => {
    const page = await signedInWith(keyReads("unverified").entry)
    await ask(page)
    await vi.waitFor(() =>
      expect(page.states.at(-1)?.account?.keys).toEqual({ status: "unverified" }),
    )
  })

  it("refuses an ask before an account signs in", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    expect(await ask(page)).toMatchObject({ ok: false, failure: { code: "invariant" } })
  })
})
