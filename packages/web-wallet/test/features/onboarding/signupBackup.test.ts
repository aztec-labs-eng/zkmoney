// @vitest-environment node
// The sign-up backup is created as a Settings add creates one: under the same name, so a new
// device's chooser finds the account from the backup's user handle, and refused beside the sign-up
// passkey's manager.
import { describe, expect, it, vi } from "vitest"

const OWNER = "0x1234567890abcdef1234567890abcdef12345678"

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  createOxideL1Reader: () => ({ predictAccountAddress: async () => OWNER }),
  deriveBootstrapKey: () => ({ address: OWNER }),
}))

const { addSignupBackup } = await import("../../../src/features/onboarding/signupBackup")
const { backupUserName } = await import("../../../src/features/backupPasskey/backupPasskeyRuntime")

describe("addSignupBackup", () => {
  it("asks for the Settings add's name, refused beside the sign-up passkey's manager", async () => {
    const asked: { userName: string; signUpAaguid?: string }[] = []
    const stop = new Error("stop at the prompt")
    const session = {
      device: { get: () => ({ credentialId: "root-id", passkeyMap: null }) },
      page: {
        chain: { oxideEnv: { read: async () => ({ env: { factory: OWNER }, publicClient: {} }) } },
      },
      auth: {
        accountRecord: async () => ({ prfAaguid: "sign-up-aaguid" }),
        createBackupPasskey: async (
          _run: unknown,
          _ceremony: unknown,
          opts: { userName: string; signUpAaguid?: string },
        ) => {
          asked.push({ userName: opts.userName, signUpAaguid: opts.signUpAaguid })
          throw stop
        },
      },
    }
    const keys = {
      account: { getAddress: () => ({ toString: () => "0xabc" }) },
      secretKey: { toBigInt: () => 1n, toBuffer: () => Buffer.alloc(32, 1) },
    }
    await expect(
      addSignupBackup({
        session: session as never,
        wallet: {} as never,
        keys: keys as never,
        tag: "priya",
        attempt: 1,
      }),
    ).rejects.toBe(stop)
    expect(backupUserName("priya", OWNER)).toBe("priya")
    expect(asked).toEqual([{ userName: "priya", signUpAaguid: "sign-up-aaguid" }])
  })
})
