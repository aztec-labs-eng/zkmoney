// @vitest-environment node
/** What a registration's session reads on its front: the beneficiary, the schedule and the passkey. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bytesToHex, zeroAddress, type Address, type PublicClient } from "viem"
import { WebAuthnAlphaAuthProvider } from "@obsidion/sdk"
import {
  registrationAddressDeps,
  registrationSessionDeps,
  type RegistrationPage,
} from "../../src/core/registration/registrationDeps"
import { BENEFICIARY, CREDENTIAL_ID, ENV, L2, REGISTRY } from "../oxide/oxideRegistrationFakes"

const TUPLE = {
  registry: REGISTRY,
  sipaFactory: "0x00000000000000000000000000000000000000f1" as Address,
  forwardingTable: "0x00000000000000000000000000000000000000f2" as Address,
}
const FEE = 7n
const MSK = new Fr(0xabn)
const X = Buffer.alloc(32, 1)
const Y = Buffer.alloc(32, 2)

/** An L1 that answers the schedule reads. It names no controller, so the registry holds them. */
const scheduleL1 = {
  getCode: async () => "0xe0",
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === "registrationController") return zeroAddress
    if (functionName === "beneficiaries") return BENEFICIARY
    if (functionName === "REGISTRATION_FEE") return FEE
    if (functionName === "REGISTRATION_MIN") return FEE * 2n
    throw new Error(`no answer for ${functionName}`)
  },
} as unknown as PublicClient

/** The client a re-derivation batches its address reads on, which no schedule read may use. */
const derivationL1 = {
  readContract: async () => {
    throw new Error("a schedule read went to the derivation client")
  },
  getCode: async () => "0xd0",
} as unknown as PublicClient

const PAGE: RegistrationPage = {
  config: { accountServiceUrl: "http://account.test", accountServiceTestMode: true },
  chain: {
    oxideTuple: { read: async () => TUPLE } as never,
    oxideEnv: { read: async () => ({ tuple: TUPLE, env: ENV, publicClient: scheduleL1 }) } as never,
  },
}
const DEPOSITS = { apply: async () => undefined }

describe("registrationAddressDeps", () => {
  it("reads the beneficiary and the schedule on the env's client when the derivation has its own", async () => {
    const deps = await registrationAddressDeps(
      "alice",
      MSK,
      L2,
      PAGE,
      "net",
      DEPOSITS,
      derivationL1,
    )

    expect(deps.beneficiary).toBe(BENEFICIARY)
    await expect(deps.scheduleFee()).resolves.toBe(FEE)
    await expect(deps.l1.getCode(REGISTRY)).resolves.toBe("0xd0")
  })
})

describe("registrationSessionDeps", () => {
  const keys = {
    account: {
      getAddress: () => ({ toString: () => L2 }),
      getAuthProvider: () =>
        new WebAuthnAlphaAuthProvider(X, Y, async () => {
          throw new Error("unused")
        }),
    },
    secretKey: MSK,
    pubkeyHex: bytesToHex(Buffer.concat([X, Y])),
  }
  const turn = <T>(run: () => Promise<T>) => run()
  const own = (accountRecord: Parameters<typeof registrationSessionDeps>[4]["accountRecord"]) => ({
    registrations: {} as never,
    sipaDeposits: DEPOSITS,
    accountRecord,
    signup: { grantToken: () => undefined },
    page: { registrationTurn: turn },
  })

  it("installs the account's own passkey under its credential id", async () => {
    const record = {
      get: async () => ({ signKeyConfig: { webauthnData: { credentialId: CREDENTIAL_ID } } }),
    }
    const deps = await registrationSessionDeps(
      "alice",
      keys as never,
      PAGE,
      "net",
      own(record as never),
    )

    expect(deps.credentialId).toBe(CREDENTIAL_ID)
    expect(deps.passkey?.key).toEqual({ qx: bytesToHex(X), qy: bytesToHex(Y) })
    expect(deps.r1Key).toEqual({ qx: bytesToHex(X), qy: bytesToHex(Y) })
  })

  it.each([
    ["a visitor's session", null],
    ["an account with no passkey credential", { get: async () => undefined }],
  ])("refuses %s, whose sweep could install no key", async (_, record) => {
    await expect(
      registrationSessionDeps("alice", keys as never, PAGE, "net", own(record as never)),
    ).rejects.toMatchObject({ code: "account.noPasskeyCredential" })
  })
})
