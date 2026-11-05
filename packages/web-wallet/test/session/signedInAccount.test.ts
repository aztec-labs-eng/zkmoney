import { afterEach, describe, expect, it } from "vitest"
import { testPage, testCore } from "../support/page"
import { createAccountRecord, createOperations } from "@obsidion/front-core"
import { AUTH_TYPE, type ObsidionAccount } from "@obsidion/sdk"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import {
  activeNamespace,
  closeSession,
  handOffAccount,
  namespaceOf,
  signedInAccount,
  switchSession,
} from "../../src/session/session"
import { writeDeviceKeys } from "../../src/platform/storage/deviceKeys"
import { runOperation } from "../../src/features/operations/operations"

const deviceDb = testPage().database

const account = (address: string) => ({
  completeAddress: address,
  signKeyConfig: {
    type: AUTH_TYPE.WEB_AUTHN,
    webauthnData: { credentialId: address, pubkey: "p" },
  },
})

afterEach(closeSession)

describe("signedInAccount", () => {
  it("saves a sign-in that committed another account to that account, not the open one", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "account-a" })
    const open = switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
    await open.accountRecord!.save(account("0xa"))
    // B commits; the page serves A until it switches.
    await writeDeviceKeys(deviceDb, { storageId: "account-b" })
    await signedInAccount(open).save(account("0xb"))

    expect(await open.accountRecord!.get()).toMatchObject({ completeAddress: "0xa" })
    const b = createAccountRecord({ db: deviceDb.scoped(namespaceOf("account-b").prefix) })
    expect(await b.get()).toMatchObject({ completeAddress: "0xb" })
  })
})

describe("handOffAccount", () => {
  it("hands a visitor's flow the account's session, where its operation and record land", async () => {
    const visitor = switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
    expect(visitor.namespace.id).toBeNull()
    await writeDeviceKeys(deviceDb, { storageId: "account-a" })
    const session = handOffAccount(visitor, {} as ObsidionAccount)

    expect(session.namespace.id).toBe("account-a")
    await signedInAccount(session).save(account("0xa"))
    await runOperation(
      session.operations,
      { operationId: "op-1", flow: "send", summary: "$1" },
      () => Promise.resolve(),
    )
    expect((await session.operations.get("op-1"))?.state).toBe("settled")
    expect(await session.accountRecord!.get()).toMatchObject({ completeAddress: "0xa" })
    const visitorOps = createOperations({ db: deviceDb.scoped(namespaceOf(null).prefix) })
    expect(await visitorOps.get("op-1")).toBeUndefined()
  })
})
