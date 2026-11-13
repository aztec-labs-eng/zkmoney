// @vitest-environment node
// The sign-up backup is created under the name a Settings add uses, so a new device's chooser finds
// the account from the backup's user handle the same way.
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
  it("creates the backup under the Settings add's name for the account", async () => {
    const asked: string[] = []
    const stop = new Error("stop at the prompt")
    const session = {
      device: { get: () => ({ credentialId: "root-id", passkeyMap: null }) },
      page: {
        chain: { oxideEnv: { read: async () => ({ env: { factory: OWNER }, publicClient: {} }) } },
      },
      auth: {
        accountRecord: async () => undefined,
        createBackupPasskey: async (
          _run: unknown,
          _ceremony: unknown,
          opts: { userName: string },
        ) => {
          asked.push(opts.userName)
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
    expect(asked).toEqual([backupUserName("priya", OWNER)])
    expect(asked).toEqual(["priya"])
  })
})
