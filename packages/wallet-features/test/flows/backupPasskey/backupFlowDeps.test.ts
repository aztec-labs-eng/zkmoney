// @vitest-environment node
/** The checks a backup's flow makes over this session's keys and records before it reads or sends. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { BackupRotationRecord, KeyedSession } from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  backupFlowDeps,
  sessionRootKey,
  signedChangeFor,
  type BackupFlowInput,
} from "../../../src/flows/backupPasskey/backupFlowDeps"
import {
  OWNER,
  SIPA,
  TWO_KEY,
  addr,
  createdRecord,
  signedRecord,
  word,
} from "../../fixtures/backupAdd"

/** The root passkey the fixtures' signed change expects, and the account it was built over. */
const ROOT = [word(14), word(15)].map((w) => Buffer.from(w.slice(2), "hex"))
const ONE_KEY = word(10)

const coded = (code: string) => expect.objectContaining({ code })

/**
 * The flow's dependencies over a session holding `record` for the owner. The wallet derives
 * `twoKey` for the change and builds `oneKey` for the root passkey alone; no read answers.
 */
function flowDeps(
  over: {
    record?: BackupRotationRecord
    credentialId?: string
    identity?: { address: string }
    twoKey?: string
    oneKey?: string
  } = {},
) {
  const { record, credentialId = "root-credential", identity, twoKey = TWO_KEY } = over
  const account = { getAddress: () => over.oneKey ?? ONE_KEY }
  const wallet = {
    createObsidionAccount: async () => account,
    deriveAccountAddress: async () => twoKey,
  }
  const session = {
    wallet: { ready: async () => wallet },
    backupRotations: { get: async () => record },
    auth: {
      sessionKeys: async () => ({
        secretKey: new Fr(7n),
        authProvider: { getPubkeys: async () => ROOT },
      }),
      providerFor: () => ({}),
    },
    device: { get: () => ({ credentialId }) },
    identity: { get: () => ({ value: identity }) },
    contractService: { ready: async () => ({}) },
    page: {
      config: {},
      chain: {
        feeTokenBridgeTuple: {
          read: async () => ({ plainWithdrawalExecutor: addr(30), l2Token: word(31) }),
        },
        oxideEnv: { read: async () => ({ env: { factory: addr(32) } }) },
      },
      oxideGenerations: async () => ({ catalog: [] }),
      activeSince: { get: () => 0 },
      now: () => 0,
    },
  }
  const reads = {
    l1PublicClient: () => ({ getBlockNumber: async () => 100n }),
    readBridgeDestination: async () => ({}),
    observeSipas: async () => ({ observed: new Map() }),
    getOxideToken: async () => ({}),
  }
  return backupFlowDeps({ session, owner: OWNER, front: {}, reads } as unknown as BackupFlowInput)
}

describe("signedChangeFor", () => {
  it("refuses a record that holds no signed change", () => {
    expect(() => signedChangeFor(undefined, "aa".repeat(64))).toThrow(
      expect.objectContaining({ code: "backupPasskey.changeUnsigned" }),
    )
  })
})

describe("the session's keys", () => {
  it("refuses a locked session's root key", async () => {
    const session = { auth: { sessionKeys: async () => undefined } } as unknown as KeyedSession
    await expect(sessionRootKey(session, {} as ObsidionWallet)).rejects.toEqual(
      coded("account.locked"),
    )
  })

  it("refuses to build the flow on a device that holds no passkey", async () => {
    await expect(flowDeps({ credentialId: "" })).rejects.toEqual(coded("account.locked"))
  })

  it("refuses to sign with a session key that is not a passkey", async () => {
    const deps = await flowDeps()
    await expect(deps.sign({} as never)).rejects.toEqual(coded("invariant"))
  })
})

describe("the record the flow acts on", () => {
  it("refuses to prepare a backup whose envelope left the record", async () => {
    const stripped = createdRecord({
      backup: { ...createdRecord().backup, envelopeHex: undefined },
    })
    await expect((await flowDeps()).prepare(stripped)).rejects.toEqual(
      coded("backupPasskey.recordStripped"),
    )
  })

  it("refuses to prepare before the session knows its wallet", async () => {
    await expect((await flowDeps()).prepare(createdRecord())).rejects.toEqual(
      coded("wallet.notReady"),
    )
  })

  it("refuses to fund a record that holds no signed change", async () => {
    const deps = await flowDeps()
    await expect(deps.fund(createdRecord(), {} as never, async () => {})).rejects.toEqual(
      coded("backupPasskey.changeUnsigned"),
    )
  })

  it("refuses to read the deposit address of a record that holds no signed change", async () => {
    await expect((await flowDeps()).l1.sweep(SIPA, 0)).rejects.toEqual(
      coded("backupPasskey.changeUnsigned"),
    )
  })

  it("refuses a deposit address read that left the address out", async () => {
    const deps = await flowDeps({ record: signedRecord() })
    await expect(deps.l1.sweep(SIPA, 0)).rejects.toEqual(coded("backupPasskey.depositUnread"))
  })

  it("refuses to publish when no account factory predicts the owner from this wallet's keys", async () => {
    const record = signedRecord()
    const deps = await flowDeps({ record })
    await expect(deps.publish(record, {} as never)).rejects.toEqual(
      coded("backupPasskey.noFactory"),
    )
  })
})

describe("the signed change the move spends under", () => {
  it("refuses a change whose two-key address is not the plan's", async () => {
    const deps = await flowDeps({ record: signedRecord(), twoKey: word(0x98) })
    await expect(deps.move.shape(word(31))).rejects.toEqual(coded("backupPasskey.changeMismatch"))
  })

  it("refuses a one-key account that is not the one the change was built over", async () => {
    const deps = await flowDeps({ record: signedRecord(), oneKey: word(0x99) })
    await expect(deps.move.shape(word(31))).rejects.toEqual(coded("backupPasskey.changeMismatch"))
  })
})
