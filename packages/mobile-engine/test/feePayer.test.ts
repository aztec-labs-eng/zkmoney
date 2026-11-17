// Who pays a batch's network fee: the account itself or, once it has rotated, the single-key
// account of its keys that holds the rail's note (docs/mobile/README.md, "A rotated account").
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { memoryBackend, openDatabase } from "@obsidion/front-core"
import {
  ObsidionAccount,
  WebAuthnAlphaAuthProvider,
  type AlphaAuthProvider,
  type ClaimSponsorContext,
} from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { feePayerAccounts, ownAddresses } from "../src/app/feePayer"

const ROOT = "aa".repeat(64)
const BACKUP = "bb".repeat(64)
const ROTATED = "0xab"
const ADDRESS_OF: Record<string, string> = {
  [ROOT]: "0xa",
  [BACKUP]: "0xb",
  [[ROOT, BACKUP].join()]: ROTATED,
}
const FPC = "0x" + "0f".repeat(32)
const sponsor = { fpcAddress: { toString: () => FPC }, railId: 1 } as unknown as ClaimSponsorContext
const MSK = "msk" as unknown as Fr

const address = (s: string) => ({ toString: () => s })
const account = (at: string): ObsidionAccount =>
  Object.assign(Object.create(ObsidionAccount.prototype), { getAddress: () => address(at) })
const provider = (key: string): AlphaAuthProvider =>
  ({
    getPubkeys: async () => [
      Buffer.from(key.slice(0, 64), "hex"),
      Buffer.from(key.slice(64), "hex"),
    ],
  } as unknown as AlphaAuthProvider)

function page(opts: {
  passkeys: string[]
  subscribed?: string[]
  backend?: ReturnType<typeof memoryBackend>
}) {
  const held = new Map<string, ObsidionAccount>()
  const created: AlphaAuthProvider[] = []
  const wallet = {
    deriveAccountAddress: async (_: Fr, keys: string[]) => address(ADDRESS_OF[keys.join()]!),
    getAccountFromAddress: async (at: { toString(): string }) => {
      const found = held.get(at.toString())
      if (!found) throw new Error("Account not found")
      return found
    },
    createObsidionAccount: async (_: Fr, signer: AlphaAuthProvider) => {
      created.push(signer)
      const [x, y] = await signer.getPubkeys()
      const at = ADDRESS_OF[Buffer.concat([x!, y!]).toString("hex")]!
      held.set(at, account(at))
      return held.get(at)!
    },
  }
  const reads = vi.fn(async (check: { toString(): string }) =>
    (opts.subscribed ?? []).includes(String(check).split("|")[0]!),
  )
  const signerFor = vi.fn((pubkeyHex: string) => provider(pubkeyHex))
  const backend = opts.backend ?? memoryBackend()
  const acting = account(ADDRESS_OF[opts.passkeys.join()]!)
  const payers = feePayerAccounts({
    wallet: wallet as never,
    subscriptionChecks: {
      held: ((check: { toString(): string }) => ({ read: () => reads(check) })) as never,
    },
    found: {
      msk: MSK,
      address: acting.getAddress().toString(),
      pubkeyHex: ROOT,
      credentialId: "cred",
      passkeys: opts.passkeys,
      role: "sign-up",
      backupEligible: true,
    },
    credentialId: "cred",
    acting,
    signer: provider(ROOT),
    signerFor,
    db: openDatabase(backend).scoped("feePayer/"),
  })
  const payer = async () => (await payers(sponsor)).payer.getAddress().toString()
  return { acting, backend, created, reads, signerFor, payer }
}

const recorded = async (backend: ReturnType<typeof memoryBackend>) => {
  const saved = await openDatabase(backend).get("feePayer/byFpc")
  return saved && JSON.parse(saved)
}

describe("the fee payer", () => {
  it("is an account with one passkey itself, read without asking for a note", async () => {
    const p = page({ passkeys: [ROOT] })
    expect(await p.payer()).toBe("0xa")
    expect(p.reads).not.toHaveBeenCalled()
  })

  it.each([
    { holds: "it holds the note", subscribed: [ROTATED] },
    { holds: "no account of its keys holds the note", subscribed: [] },
  ])("is a rotated account itself when $holds, and nothing is recorded", async ({ subscribed }) => {
    const p = page({ passkeys: [ROOT, BACKUP], subscribed })
    expect(await p.payer()).toBe(ROTATED)
    expect(await recorded(p.backend)).toBeUndefined()
  })

  it("is a rotated account's previous account where that holds the note, opened with the app's passkey and recorded per ClaimFPC", async () => {
    const p = page({ passkeys: [ROOT, BACKUP], subscribed: ["0xa"] })
    expect(await p.payer()).toBe("0xa")
    expect(p.signerFor).toHaveBeenCalledWith(ROOT, [ROOT])
    expect(p.created).toEqual([p.signerFor.mock.results[0]!.value])
    expect(await recorded(p.backend)).toEqual({ [FPC]: { address: "0xa", passkey: ROOT } })
  })

  it("is read from the record on the next launch, which opens the previous account again without asking for a note", async () => {
    const backend = memoryBackend()
    await page({ passkeys: [ROOT, BACKUP], subscribed: ["0xa"], backend }).payer()

    const next = page({ passkeys: [ROOT, BACKUP], backend })
    expect(await next.payer()).toBe("0xa")
    expect(next.reads).not.toHaveBeenCalled()
    expect(next.created).toHaveLength(1)
  })

  it("is the backup passkey's single-key account where that holds the note, opened with a signer that never signs", async () => {
    const p = page({ passkeys: [ROOT, BACKUP], subscribed: ["0xb"] })
    expect(await p.payer()).toBe("0xb")
    expect(p.signerFor).not.toHaveBeenCalledWith(BACKUP, expect.anything())
    const [, silent] = p.created
    expect(silent).toBeInstanceOf(WebAuthnAlphaAuthProvider)
    await expect(
      (silent as WebAuthnAlphaAuthProvider).signChallenge(Buffer.alloc(32)),
    ).rejects.toMatchObject({ code: "invariant" })
  })
})

describe("the accounts a sign-in may find in the PXE", () => {
  const derive = vi.fn(async (_: Fr, keys: readonly string[]) => ADDRESS_OF[keys.join()]!)

  it("are the account alone when it lists one passkey", async () => {
    expect(await ownAddresses({ msk: MSK, address: "0xa", passkeys: [ROOT] }, derive)).toEqual([
      "0xa",
    ])
    expect(derive).not.toHaveBeenCalled()
  })

  it("are the account and the single-key account of each of its keys once it has rotated", async () => {
    expect(
      await ownAddresses({ msk: MSK, address: ROTATED, passkeys: [ROOT, BACKUP] }, derive),
    ).toEqual([ROTATED, "0xa", "0xb"])
  })
})
