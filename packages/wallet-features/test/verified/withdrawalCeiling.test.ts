// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { CredentialStanding } from "../../src/verified/credential"
import {
  selectWithdrawalCeiling,
  type WithdrawalCeilingReads,
} from "../../src/verified/withdrawalCeiling"
import { A_MONTH, LIMIT, ROUTES } from "../flows/deposit/verifiedHarness"

const VALID: CredentialStanding = { kind: "valid", ...A_MONTH }
const READS: WithdrawalCeilingReads = {
  standing: VALID,
  routes: ROUTES,
  mainPortal: ROUTES.bridge.portal,
  direct: true,
}

describe("selectWithdrawalCeiling", () => {
  it.each<[string, Partial<WithdrawalCeilingReads>]>([
    ["a valid credential", {}],
    ["one due for renewal", { standing: { kind: "renew", ...A_MONTH } }],
    [
      "Main's portal in another letter case",
      { mainPortal: `0x${ROUTES.bridge.portal.slice(2).toUpperCase()}` },
    ],
  ])("is the tier's limit with %s", (_, reads) => {
    expect(selectWithdrawalCeiling({ ...READS, ...reads })).toBe(LIMIT)
  })

  it.each<[string, Partial<WithdrawalCeilingReads>]>([
    ["no credential", { standing: { kind: "none" } }],
    ["an unread credential", { standing: undefined }],
    ["no verified route", { routes: null }],
    ["Main on another portal", { mainPortal: ROUTES.sipaFactory }],
    ["Main's portal unread", { mainPortal: undefined }],
    ["a payout that is not direct", { direct: false }],
  ])("is withheld with %s", (_, reads) => {
    expect(selectWithdrawalCeiling({ ...READS, ...reads })).toBeUndefined()
  })
})
