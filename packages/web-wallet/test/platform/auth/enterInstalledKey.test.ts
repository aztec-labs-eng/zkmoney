// @vitest-environment node
/**
 * A fresh-browser sign-in over the real auth service and real P-256 signatures, with only an anchor
 * that looks at the master key (as the campaign's signup record does). The key a registry-named L1
 * account installed is the credential's own, so the sign-in takes one assertion and adopts that
 * key; a nameless account is not read, and the second assertion recovers the same one. A backup
 * passkey's user handle is read in `enterBackupByHandle.test.ts`.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { committed, pageOver, testPage } from "../../support/page"
import { openTestSession } from "../../support/session"
import {
  accountOf,
  accounts,
  ADDR,
  freshBrowserWithPasskey,
  gateFor,
  h,
  held,
  masterKeyOnly,
  NAME,
  NAMELESS,
  nameAlice,
  page,
  signInDeps,
  signInHooks,
  unnamedGenerations,
} from "../../support/freshBrowserSignIn"
import { WebAlphaAuthService } from "../../../src/platform/auth/WebAlphaAuthService"
import { WebPasskeyIdentityMap } from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { cachedMsk } from "../../../src/platform/storage/activeStorage"
import type { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"

const { enterWithPasskey } = await import(
  "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
)
const { credentialIdToMetadata } = await import("@obsidion/front-core")

/** A laptop whose browser labels a cross-device answer as its own, or one that does not. */
const laptopOver = (ceremony: FakePasskeyCeremony, misreportsCrossDevice: boolean) =>
  new WebAlphaAuthService({
    ...pageOver(testPage().database),
    rpId: "localhost",
    ceremony,
    posture: () => "laptop",
    misreportsCrossDevice: () => misreportsCrossDevice,
  })

signInHooks()

describe("a sign-in anchored only by the master key adopts the credential's real key", () => {
  const authKey = (pubkey: string) => ({
    key: { qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` },
    metadata: `0x${"07".repeat(16)}`,
  })
  /** The credential's own key, as registration installs it on the L1 account. */
  const installed = (created: { pubkey: string; credentialId: string }) => {
    h.getCode.mockResolvedValue("0x6080")
    h.readAuthKeys.mockResolvedValue([
      { ...authKey(created.pubkey), metadata: credentialIdToMetadata(created.credentialId) },
    ])
  }
  /** Only the passkey's own master key names an account; the signature's sibling candidate does not. */
  const namesOnly = (secret: Fr) =>
    h.readNameOf.mockImplementation(async (_registry: string, at: string) =>
      at === accountOf(secret) ? NAME : NAMELESS,
    )

  it("a named account's installed key settles the sign-in in one assertion", async () => {
    const { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress } =
      await freshBrowserWithPasskey()
    namesOnly(created.secretKey)
    installed(created)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(h.readAuthKeys).toHaveBeenCalled()
    expect(ceremony.asserts).toHaveLength(1)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, [key]]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
    expect(await accounts().get()).toMatchObject({
      completeAddress: `${ADDR}:complete`,
      signKeyConfig: {
        webauthnData: { credentialId: created.credentialId, pubkey: created.pubkey },
      },
    })
  })

  it("two named accounts holding the key with different sets: ambiguous before any second assertion", async () => {
    const { ceremony, created, wallet, createObsidionAccount } = await freshBrowserWithPasskey()
    h.readNameOf.mockResolvedValue(NAME)
    h.getCode.mockResolvedValue("0x6080")
    h.readAuthKeys.mockImplementation(async (at: string) =>
      at === accountOf(created.secretKey)
        ? [authKey(created.pubkey)]
        : [authKey(created.pubkey), authKey("ef".repeat(64))],
    )
    const { gate } = gateFor()
    const before = held()
    await expect(
      enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate,
        tiers: masterKeyOnly(created.secretKey),
        chooser: true,
      }),
    ).rejects.toMatchObject({ code: "passkey.ambiguous" })
    expect(ceremony.asserts).toHaveLength(1)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(createObsidionAccount).not.toHaveBeenCalled()
    expect(await accounts().get()).toBeUndefined()
    expect(held()).toBe(before)
  })

  it("a nameless account's installed key is not read: the second assertion recovers the same key", async () => {
    const { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress } =
      await freshBrowserWithPasskey()
    installed(created)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(h.getCode).not.toHaveBeenCalled()
    expect(h.readAuthKeys).not.toHaveBeenCalled()
    expect(ceremony.asserts).toHaveLength(2)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, [key]]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
    expect(await accounts().get()).toMatchObject({
      completeAddress: `${ADDR}:complete`,
      signKeyConfig: {
        webauthnData: { credentialId: created.credentialId, pubkey: created.pubkey },
      },
    })
  })

  it("a record-present discoverable sign-in still carries the passkey's name on the unclaimed result", async () => {
    const { created, wallet } = await freshBrowserWithPasskey()
    // A device record for the credential (as storeAccount writes), so the returning discoverable
    // sign-in takes beginRecovery's record branch instead of the unsettled one. The name the passkey carries must survive that branch.
    await (h.service as WebAlphaAuthService).recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: ADDR,
      pubkey: created.pubkey,
      isMskRoot: true,
    })
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect((result as { userHandle?: string }).userHandle).toBe("@alice")
  })

  it("the name the passkey carries names a registered claim, with nothing typed", async () => {
    const { created, wallet } = await freshBrowserWithPasskey()
    nameAlice()
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: true, handle: "alice", address: ADDR })
  })

  describe("on a laptop whose browser mislabels a cross-device answer", () => {
    /**
     * The phone's passkey, signed in from a laptop; `route` is which copy answers. Google Password
     * Manager derives differently per route, so the two routes reach the account by different slots.
     */
    async function laptopSignIn(route: "cross-device" | "local", misreports = true) {
      const setup = await freshBrowserWithPasskey("gpm")
      setup.ceremony.opts.route = route
      setup.ceremony.opts.attachment = "platform"
      h.service = laptopOver(setup.ceremony, misreports)
      openTestSession({ auth: h.service })
      return setup
    }
    /** The PRF slot this browser's record of the passkey names after the sign-in. */
    const recordedSlot = async (credentialId: string) => {
      const map = new WebPasskeyIdentityMap(testPage().database, "localhost", () => Date.now())
      return (await map.get(credentialId))?.prfSlot
    }
    const signIn = (wallet: unknown, tiers: AnchorTier[]) =>
      enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate: gateFor("phone").gate,
        tiers,
        chooser: true,
      })

    /**
     * The account was built from the passkey's own master key, stored under it, and that key is
     * the one the session now holds, in memory and in the cache the next load restores from.
     */
    const committedTheAccount = async (
      created: { secretKey: Fr; pubkey: string; credentialId: string },
      createObsidionAccount: ReturnType<typeof vi.fn>,
    ) => {
      expect(createObsidionAccount).toHaveBeenCalledTimes(1)
      expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
      expect(await accounts().get()).toMatchObject({
        completeAddress: `${ADDR}:complete`,
        signKeyConfig: { webauthnData: { pubkey: created.pubkey } },
      })
      const service = h.service as WebAlphaAuthService
      expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
      expect(cachedMsk(committed())).toMatchObject({
        credentialId: created.credentialId,
        msk: created.secretKey.toString(),
      })
      expect(committed().storageId).toBe(cachedMsk(committed())?.storageId)
    }
    const committedNothing = async (
      createObsidionAccount: ReturnType<typeof vi.fn>,
      before: string,
    ) => {
      expect(createObsidionAccount).not.toHaveBeenCalled()
      expect(await accounts().get()).toBeUndefined()
      expect(held()).toBe(before)
    }

    it("the phone over QR, mislabelled: the anchored candidate is committed, from the QR slot", async () => {
      const { created, wallet, createObsidionAccount } = await laptopSignIn("cross-device")
      const result = await signIn(wallet, masterKeyOnly(created.secretKey))
      expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
      await committedTheAccount(created, createObsidionAccount)
      expect(await recordedSlot(created.credentialId)).toBe("first")
    })

    it("this Mac's own synced copy, honestly labelled: the same account, from the local slot", async () => {
      const { created, wallet, createObsidionAccount } = await laptopSignIn("local")
      const result = await signIn(wallet, masterKeyOnly(created.secretKey))
      expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
      await committedTheAccount(created, createObsidionAccount)
      expect(await recordedSlot(created.credentialId)).toBe("second")
    })

    it("no anchor for either candidate commits nothing", async () => {
      const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
      const before = held()
      const absent: CandidateProbe = async () => "absent"
      const result = await signIn(wallet, [{ name: "campaign", probes: [absent] }])
      expect(result).toMatchObject({ entered: false, reason: "unknown" })
      await committedNothing(createObsidionAccount, before)
    })

    describe("with the retired-rollup list failed to load", () => {
      beforeEach(() => {
        h.generations = { ...unnamedGenerations, catalogIncomplete: true }
      })

      it("refuses an account-less key instead of sending it to a name claim", async () => {
        const { created, wallet } = await laptopSignIn("local", false)
        await expect(signIn(wallet, masterKeyOnly(created.secretKey))).rejects.toMatchObject({
          code: "identity.unavailable",
        })
      })

      it("marks a key no anchor names as unresolved on an incomplete catalog, keeping its evidence", async () => {
        const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
        const before = held()
        const absent: CandidateProbe = async () => "absent"
        const result = await signIn(wallet, [{ name: "campaign", probes: [absent] }])
        expect(result).toMatchObject({ entered: false, reason: "unknown", catalogIncomplete: true })
        expect(result).toHaveProperty("addresses")
        await committedNothing(createObsidionAccount, before)
      })
    })

    describe("steered to the phone", () => {
      const phoneSignIn = (wallet: unknown, tiers: AnchorTier[], hints?: object) =>
        enterWithPasskey(wallet as never, page, undefined, {
          signIn: signInDeps,
          contractService: {} as never,
          gate: gateFor().gate,
          tiers,
          phone: true,
          ...(hints ? { hints: hints as never } : {}),
        })
      const PHONE_HINTS = ["hybrid", "security-key"]

      it("a held key never answers: the prompt runs, steered, and the phone's answer is committed", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "cross-device",
        )
        await signIn(wallet, masterKeyOnly(created.secretKey))
        expect(cachedMsk(committed())).toBeTruthy()
        const asked = ceremony.assertRequests.length
        createObsidionAccount.mockClear()
        const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey))
        expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
        expect(ceremony.assertRequests.length).toBeGreaterThan(asked)
        expect(ceremony.assertRequests[asked]!.hints).toEqual(PHONE_HINTS)
        expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
      })

      it("a pinned sign-in names the cross-device transports and the phone's hints", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "cross-device",
        )
        const asked = ceremony.assertRequests.length
        const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey), {
          credentialId: created.credentialId,
        })
        expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
        // The pinned request; the key-settling second one is deliberately unsteered.
        const request = ceremony.assertRequests[asked]!
        expect(request.hints).toEqual(PHONE_HINTS)
        expect(request.transports).toEqual(["hybrid", "usb", "nfc", "ble", "smart-card"])
        await committedTheAccount(created, createObsidionAccount)
      })

      it("this Mac's diverged copy answering anyway commits nothing", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "local",
          false,
        )
        ceremony.creds.get(created.credentialId)!.secret = new Uint8Array(32).fill(7)
        const before = held()
        for (const hints of [undefined, { credentialId: created.credentialId }]) {
          const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey), hints)
          expect(result).toMatchObject({ entered: false, reason: "unknown" })
        }
        await committedNothing(createObsidionAccount, before)
      })
    })

    it("an anchor that names both candidates, or cannot answer, commits nothing", async () => {
      const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
      const before = held()
      const both: CandidateProbe = async () => "anchored"
      await expect(signIn(wallet, [{ name: "campaign", probes: [both] }])).rejects.toMatchObject({
        code: "passkey.ambiguous",
      })
      const down: CandidateProbe = async () => {
        throw new Error("campaign unreachable")
      }
      await expect(signIn(wallet, [{ name: "campaign", probes: [down] }])).rejects.toThrow(
        /unreachable/,
      )
      await committedNothing(createObsidionAccount, before)
    })
  })
})
