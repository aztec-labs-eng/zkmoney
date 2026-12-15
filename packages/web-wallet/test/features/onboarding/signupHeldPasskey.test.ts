// A signup's passkey made before the claim: held until Activate, given up for a new tag, and its
// saved account kept for the next claim.
import { describe, expect, it, vi } from "vitest"
import { backupRefused } from "@obsidion/passkey-web"
import { WalletError } from "@obsidion/core/errors"
import { BackupCredentialIdLengthError } from "@obsidion/sdk"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { signupBackup } from "../../../src/app/signupBackup"
import { testCore } from "../../support/page"
import { flush, openSignup as open, signupFlowHooks } from "../../support/signupFlowHarness"

signupFlowHooks()

describe("a passkey made before the claim", () => {
  it("is held with no account saved, and a new tag gives it up", async () => {
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    flow.createChosenAccount()
    await flush()
    expect(flow.state.get()).toMatchObject({ step: "ready", rootPasskey: { securityKey: false } })
    expect(session.device.get().storageId).toBeNull()
    expect(io.saveMadeAccount).not.toHaveBeenCalled()
    expect(io.fireOnboarding.mock.calls.map(([name]) => name)).not.toContain(
      "onboarding_account_created",
    )

    await flow.rerollDrawnTag()
    expect(flow.state.get()).toMatchObject({ step: "invite", rootPasskey: undefined })
    expect(session.device.get().storageId).toBeNull()
    expect(front.discardPasskey).toHaveBeenCalledWith("made")
  })

  it("is given up by a pick of the visitor's own tag, even when its manager refuses the delete", async () => {
    const { flow, io, front } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    flow.createChosenAccount()
    await flush()
    front.discardPasskey.mockImplementation(() => {
      throw new Error("refused")
    })
    await expect(flow.pickOwnTag("mine")).resolves.toBeUndefined()
    expect(flow.state.get()).toMatchObject({ step: "invite", rootPasskey: undefined })
  })

  it("keeps its saved account once a claim ran for it, even one the claim refused", async () => {
    // The device names the passkey the create below makes, as a saved account's does.
    await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const saved = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(saved)
    io.claimTag.mockRejectedValueOnce(new Error("refused"))
    flow.createChosenAccount()
    await flush()
    flow.activateAccount()
    await vi.waitFor(() => expect(io.claimTag).toHaveBeenCalledOnce())
    await flush()
    await flow.rerollDrawnTag()
    expect(front.discardPasskey).not.toHaveBeenCalled()
    // The next claim runs for the same account under the new tag.
    expect(session.device.get().credentialId).toBe("made")
    expect(flow.state.get().keys).toBeDefined()
  })

  it.each([
    ["commits keeps its account", true],
    ["fails is given up", false],
  ])("waits on a save the busy sheet's close left running: one that %s", async (_, commits) => {
    // The device names the passkey the create below makes, as a saved account's does.
    await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const saved = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    let settle!: () => void
    io.saveMadeAccount.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle = () => (commits ? resolve(saved) : reject(new Error("save failed")))
        }),
    )
    flow.createChosenAccount()
    await flush()
    flow.activateAccount()
    await vi.waitFor(() => expect(io.saveMadeAccount).toHaveBeenCalledOnce())
    flow.closeBusySheet(false)
    const dropped = flow.rerollDrawnTag()
    await flush()
    expect(front.discardPasskey).not.toHaveBeenCalled()

    settle()
    await dropped
    expect(io.claimTag).not.toHaveBeenCalled()
    if (commits) {
      expect(front.discardPasskey).not.toHaveBeenCalled()
      expect(session.device.get().credentialId).toBe("made")
      expect(flow.state.get().keys).toBeDefined()
    } else {
      expect(front.discardPasskey).toHaveBeenCalledWith("made")
      expect(flow.state.get()).toMatchObject({ step: "invite", keys: undefined })
    }
  })

  it.each([
    // What the make throws for a 129-byte credential id, before anything is written.
    { refusal: "credential-too-long", error: new BackupCredentialIdLengthError(129) },
    { refusal: "same-manager", error: backupRefused("same-manager") },
  ] as const)("goes back to the picker, refused as $refusal", async ({ refusal, error }) => {
    const { flow, io, front } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    Object.assign(front, {
      signupBackup: {
        ...signupBackup,
        make: async () => {
          throw error
        },
      },
    })
    flow.createChosenAccount()
    await flush()
    expect(flow.state.get().step).toBe("ready")
    flow.pickBackup()
    flow.addBackup()
    await vi.waitFor(() => expect(flow.state.get().backupBusy).toBe(false))
    expect(flow.state.get()).toMatchObject({
      step: "backup",
      backupRefused: refusal,
      modalError: undefined,
    })
  })

  it("shows any other refused backup on the card, with the refusal as its cause", async () => {
    const { flow, io, front } = await open(undefined, "drawn", {}, true)
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    const refused = backupRefused("no-prf")
    Object.assign(front, {
      signupBackup: {
        ...signupBackup,
        make: async () => {
          throw refused
        },
      },
    })
    flow.createChosenAccount()
    await flush()
    flow.pickBackup()
    flow.addBackup()
    await vi.waitFor(() => expect(flow.state.get().backupBusy).toBe(false))
    expect(flow.state.get()).toMatchObject({ step: "backup", modalError: undefined })
    expect(flow.state.get().backupRefusal).toEqual({
      code: "passkey.backupRefused",
      data: refused.data,
      cause: refused,
    })
  })

  it("is never one an earlier visit made, even after this visit adds its backup", async () => {
    await writeDeviceKeys(testCore().database, {
      storageId: "a1",
      credentialId: "earlier",
      msk: "0x01",
    })
    const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
    const address = `0x${"cd".repeat(32)}`
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const account = {
      getAddress: () => ({ toString: () => address }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, {
      sessionKeys: async () => ({ secretKey: {}, authProvider }),
      recoverFromCache: async () => ({ expectedAddress: address, credentialId: "earlier" }),
    })
    io.reuse.mockResolvedValueOnce({ account })
    const add = vi.fn(async ({ session: s }: { session: unknown }) => ({
      account,
      session: s,
      passkey: { securityKey: true },
    }))
    Object.assign(front, {
      signupBackup: {
        ...signupBackup,
        passkeyOf: () => ({ securityKey: false }),
        add,
      },
    })
    flow.backupFromHome()
    await flush()
    flow.addBackup()
    await vi.waitFor(() => expect(flow.state.get().backupPasskey).toBeDefined())
    await flow.rerollDrawnTag()
    expect(front.discardPasskey).not.toHaveBeenCalled()
  })
})

describe("a claim only the sign-up passkey may make", () => {
  it("is not run again on this session: the retry goes to the sign-in that picks the signup up", async () => {
    await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
    const { flow, io, session, navigate } = await open(undefined, "drawn", {}, true)
    const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
    const saved = {
      getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
      getAuthProvider: () => authProvider,
    }
    Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
    io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
    io.saveMadeAccount.mockResolvedValueOnce(saved)
    io.claimTag.mockRejectedValue(new WalletError("account.firstPasskeyRequired"))
    flow.createChosenAccount()
    await flush()
    flow.activateAccount()
    await vi.waitFor(() =>
      expect(flow.state.get()).toMatchObject({ step: "claim", modalBusy: false }),
    )
    expect(flow.state.get().modalError).toMatchObject({ kind: "claim" })
    await flow.claimTagStep()
    expect(io.claimTag).toHaveBeenCalledOnce()
    expect(navigate).toHaveBeenCalledWith("/enter", expect.anything())
  })
})
