// A signup a sign-in restarted: the account it found has no account record, so the signup picks
// its passkey back up and stops on the passkey-ready card, where the backup its first run added can
// be brought back before the claim.
import { describe, expect, it, vi } from "vitest"
import { backupRefused, existingBackupRefused } from "@obsidion/passkey-web"
import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import { signupBackup } from "../../../src/app/signupBackup"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { flush, openSignup as open, signupFlowHooks } from "../../support/signupFlowHarness"
import { seedRegistration } from "../../support/registrationFixtures"

signupFlowHooks()

const ONE_KEY = `0x${"cd".repeat(32)}`
const TWO_KEY = `0x${"ef".repeat(32)}`
const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
const accountAt = (address: string) => ({
  getAddress: () => ({ toString: () => address }),
  getAuthProvider: () => authProvider,
})

/** The signup a sign-in handed `@cris` to, over the key that sign-in cached. */
async function restarted(search = "resume=1&restart=1") {
  const opened = await open(
    undefined,
    undefined,
    { pathname: "/claim/cris", routeHandle: "cris", params: new URLSearchParams(search) },
    true,
    {
      auth: {
        sessionKeys: async () => ({ secretKey: {}, authProvider }),
        recoverFromCache: async () => ({ expectedAddress: ONE_KEY, credentialId: "sign-up" }),
      },
      io: { reuse: vi.fn(async () => ({ account: accountAt(ONE_KEY) })) },
    },
  )
  Object.assign(opened.front, {
    signupBackup: { ...signupBackup, passkeyOf: () => ({ securityKey: false }) },
  })
  await vi.waitFor(() => expect(opened.flow.state.get().step).toBe("ready"))
  return opened
}

describe("a signup a sign-in restarted", () => {
  it("stops on the passkey-ready card with the cached key, claiming nothing", async () => {
    const { flow, io, navigate } = await restarted()
    expect(flow.restarted).toBe(true)
    expect(flow.state.get()).toMatchObject({ step: "ready", address: ONE_KEY })
    expect(io.reuse).toHaveBeenCalledOnce()
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it("reports no account creation: the first run made the account, and a reload makes none", async () => {
    const { io } = await restarted()
    const created = io.fireOnboarding.mock.calls.filter(
      ([event]) => event === "onboarding_account_created",
    )
    expect(created).toEqual([])
  })

  it("moves to the set the backup it already has completes before the claim", async () => {
    const { flow, front, io } = await restarted()
    const useExisting = vi.fn(async ({ session }: { session: unknown }) => ({
      account: accountAt(TWO_KEY),
      session,
      passkey: { securityKey: false, deviceBound: false },
    }))
    Object.assign(front.signupBackup!, { useExisting })
    flow.useExistingBackup()
    await vi.waitFor(() => expect(flow.state.get().step).toBe("accountReady"))
    expect(flow.state.get()).toMatchObject({ address: TWO_KEY, backupBusy: false })
    expect(io.claimTag).not.toHaveBeenCalled()
  })

  it("keeps the card, with the reason, when the pick is the sign-up passkey", async () => {
    const { flow, front } = await restarted()
    Object.assign(front.signupBackup!, {
      useExisting: async () => {
        throw existingBackupRefused("sign-up")
      },
    })
    flow.useExistingBackup()
    await vi.waitFor(() => expect(flow.state.get().backupBusy).toBe(false))
    expect(flow.state.get()).toMatchObject({
      step: "ready",
      address: ONE_KEY,
      backupRefusal: { code: "passkey.existingBackupRefused", data: { kind: "sign-up" } },
    })
  })

  it.each(["no-prf", "unverified"] as const)(
    "keeps the card with a pick's own reason when the pick is refused as %s, never a new backup's",
    async (kind) => {
      const { flow, front } = await restarted()
      const refused = existingBackupRefused(kind)
      Object.assign(front.signupBackup!, {
        useExisting: async () => {
          throw refused
        },
      })
      flow.useExistingBackup()
      await vi.waitFor(() => expect(flow.state.get().backupBusy).toBe(false))
      const shown = flow.state.get().backupRefusal
      expect(shown).toEqual({
        code: "passkey.existingBackupRefused",
        data: { kind },
        cause: refused,
      })
      expect(codeCopy({ code: "passkey.existingBackupRefused", data: { kind } })).not.toBe(
        codeCopy(backupRefused(kind)),
      )
    },
  )

  it("a closed prompt leaves the card as it was", async () => {
    const { flow, front } = await restarted()
    Object.assign(front.signupBackup!, {
      useExisting: async () => {
        throw new DOMException("Dismissed", "NotAllowedError")
      },
    })
    flow.useExistingBackup()
    await vi.waitFor(() => expect(flow.state.get().backupBusy).toBe(false))
    expect(flow.state.get()).toMatchObject({ step: "ready", backupRefusal: undefined })
    expect(flow.state.get().modalError).toBeUndefined()
  })
})

describe("a resumed signup the sign-in did not restart", () => {
  it("opens on its tag, with no passkey picked back up", async () => {
    const { flow, io } = await open(
      undefined,
      undefined,
      { pathname: "/claim/cris", routeHandle: "cris", params: new URLSearchParams("resume=1") },
      true,
    )
    await flush()
    expect(flow.restarted).toBe(false)
    expect(flow.state.get().step).toBe("invite")
    expect(io.reuse).not.toHaveBeenCalled()
  })
})

describe("a signup a sign-in restarted, over a reservation that awaits its deposit", () => {
  it("stops on the passkey-ready card instead of opening the deposit sheet", async () => {
    await seedRegistration({
      account: `0x${"0".repeat(38)}aa`,
      tag: "cris",
      nameHash: `0x${"77".repeat(32)}`,
      l2Address: ONE_KEY,
      r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
      credentialId: "sign-up",
      l1ChainId: 11155111,
      sipaAddress: `0x${"0".repeat(38)}c3`,
      fee: "500000000000000000",
      depositToken: `0x${"0".repeat(38)}d4`,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
      terms: {
        deadline: Math.floor(Date.now() / 1000) + 7200,
        fee: "500000000000000000",
        minDeposit: "0",
      },
    } as PendingRegistrationRecord)
    const { flow, io, navigate, session } = await restarted()
    await flush()
    expect(flow.state.get().step).toBe("ready")
    expect(io.claimTag).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(session.page.depositSheet.get()).toBe(false)
  })
})
