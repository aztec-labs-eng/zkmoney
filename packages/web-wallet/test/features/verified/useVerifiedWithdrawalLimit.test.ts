/** The limit the withdraw screen takes from the account's credential. */
import { act, createElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import type { HeldCredential } from "@obsidion/sdk"
import { useVerifiedWithdrawalLimit } from "@obsidion/wallet-features/flows/useVerifiedWithdrawalLimit"
import { fakeReads } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, pageRoot } from "../../support/page"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_ROUTES,
} from "../../support/verifiedDeployment"

const { portal, verification } = VERIFIED_ROUTES.bridge

afterEach(closeTestSession)

it("takes effect on an open screen when the credential arrives", async () => {
  let held: HeldCredential | null = null
  const credential = testQuery()<[], HeldCredential | null>("credential", {
    load: async () => held,
  })()
  const session = openTestSession({
    config: {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
    accountRecord: {},
    credential,
  })
  Object.assign(
    session.page.chain,
    fakeReads({ oxideDeployment: () => VERIFIED_DEPLOYMENT, oxideTuple: () => ({ portal }) }),
  )
  let shown: bigint | undefined
  const Probe = () => {
    shown = useVerifiedWithdrawalLimit(session)
    return null
  }
  const root = pageRoot(document.createElement("div"))
  await act(async () => root.render(createElement(Probe)))
  await act(async () => void (await credential.read()))
  expect(shown).toBeUndefined()

  held = { validUntil: Math.floor(session.page.now() / 1000) + 86_400 }
  await act(async () => credential.refresh())
  await vi.waitFor(() => expect(shown).toBe(BigInt(verification.depositLimit)))
  await act(async () => root.unmount())
})
