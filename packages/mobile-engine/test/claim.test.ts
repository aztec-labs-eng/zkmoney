// The sign-up's ports for a registration's broadcast: the records it reads, the account it sends
// from and re-signs with, and the NameClaims it caches a claim in.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createNameClaims,
  createSipaDeposits,
  createTurn,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type PendingRegistrationRecord,
  type RecordSet,
  type RegistrationEnvRead,
  type RegistrationStore,
} from "@obsidion/front-core"
import { createPace } from "@obsidion/core/cadence"
import type { ObsidionAccount } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { openClaims } from "../src/app/claim"

const ADDRESS = `0x${"cd".repeat(32)}`
const PUBKEY = `0x${"0a".repeat(32)}${"0b".repeat(32)}`
const CREDENTIAL = "credential-id"
const l1Address = (byte: string) => `0x${byte.repeat(20)}`
const ENV: RegistrationEnvRead = {
  tuple: {
    registry: l1Address("11"),
    forwardingTable: l1Address("12"),
    token: l1Address("13"),
    feeToken: l1Address("14"),
    sipaFactory: l1Address("15"),
  } as OxideEnvTuple,
  env: {} as RegistrationEnvRead["env"],
  publicClient: {} as RegistrationEnvRead["publicClient"],
}
const RECORD = { sipaAddress: l1Address("c3"), l2Address: ADDRESS } as PendingRegistrationRecord

/** The sign-up's claim over a registration view the test sets, and its ports. */
function claims(view: RecordSet<PendingRegistrationRecord>) {
  const db = openDatabase(memoryBackend())
  const now = Date.now
  const pace = createPace()
  const query = queries({ pace, visible: memoryStore(true), now })
  const account = {
    getAddress: () => ({ toString: () => ADDRESS }),
    getCompleteAddress: () => Promise.resolve({ toString: () => ADDRESS }),
    getAuthProvider: () => ({}),
  } as unknown as ObsidionAccount
  const secretKey = new Fr(7n)
  const nameClaims = createNameClaims({ db })
  const registrations = { view: memoryStore(view) } as unknown as RegistrationStore
  const opened = openClaims({
    registrations,
    nameClaims,
    turn: createTurn(),
    deposits: createSipaDeposits({ db, now, account: true }),
    page: {
      config: { accountServiceUrl: "https://account-service.test", accountServiceTestMode: false },
      chain: {
        oxideTuple: query<[], OxideEnvTuple>("oxideTuple", {
          load: () => Promise.resolve(ENV.tuple),
        })(),
        oxideEnv: query<[], RegistrationEnvRead>("oxideEnv", {
          load: () => Promise.resolve(ENV),
        })(),
      },
    },
    networkId: "0x01",
    account,
    secretKey,
    pubkeyHex: PUBKEY,
    credentialId: CREDENTIAL,
    wakeBroadcasts: () => undefined,
  })
  return { ...opened, account, secretKey, nameClaims, registrations }
}

describe("the sign-up's registration ports", () => {
  it.each([
    { name: "before they load", view: { records: [RECORD], loaded: false, failed: false } },
    { name: "once their read failed", view: { records: [RECORD], loaded: false, failed: true } },
  ])("refuses the records $name", ({ view }) => {
    expect(() => claims(view).ports.records()).toThrow(
      expect.objectContaining({ code: "wallet.notReady" }),
    )
  })

  it("reads the records once they load", () => {
    expect(claims({ records: [RECORD], loaded: true, failed: false }).ports.records()).toEqual([
      RECORD,
    ])
  })

  it("sends from the account, and re-signs with its master key and passkey", async () => {
    const page = claims({ records: [RECORD], loaded: true, failed: false })
    const unlocked = await page.ports.unlocked()
    expect(unlocked?.account).toBe(page.account)
    const signDeps = await unlocked!.signDeps(RECORD)
    expect(signDeps.masterSecret).toBe(page.secretKey)
    expect(signDeps.credentialId).toBe(CREDENTIAL)
    expect(signDeps.r1Key).toEqual({ qx: `0x${"0a".repeat(32)}`, qy: `0x${"0b".repeat(32)}` })
  })

  it("caches a broadcast's claim in the sign-up's own NameClaims and records", () => {
    const page = claims({ records: [], loaded: true, failed: false })
    expect(page.ports.nameClaims).toBe(page.nameClaims)
    expect(page.ports.registrations).toBe(page.registrations)
  })
})
