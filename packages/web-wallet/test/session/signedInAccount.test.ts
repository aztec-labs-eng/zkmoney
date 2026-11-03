import { afterEach, describe, expect, it } from "vitest"
import { createAccountRecord } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { setActiveStorageId } from "../../src/platform/storage/activeStorage"
import { pageDatabase } from "../../src/platform/storage/deviceKeys"
import {
  activeNamespace,
  closeSession,
  namespaceOf,
  signedInAccount,
  switchSession,
} from "../../src/session/session"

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
    await setActiveStorageId("account-a")
    const open = switchSession(activeNamespace(), pageSessionDeps)
    await open.accountRecord!.save(account("0xa"))
    // B commits; the page serves A until it switches.
    await setActiveStorageId("account-b")
    await signedInAccount().save(account("0xb"))

    expect(await open.accountRecord!.get()).toMatchObject({ completeAddress: "0xa" })
    const b = createAccountRecord({ db: pageDatabase().scoped(namespaceOf("account-b").prefix) })
    expect(await b.get()).toMatchObject({ completeAddress: "0xb" })
  })
})
