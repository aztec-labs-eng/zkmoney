// @vitest-environment node
/**
 * The wallet's email paylink policy: off as checked in, decided by flavor alone, and a refusal
 * that carries no side effect. Tests that exercise the retained email paths mock
 * `src/config/features`; this suite pins the product default.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { Point } from "@aztec/aztec.js/fields"
import { encodePaylinkInline } from "@obsidion/sdk"
import { emailPaylinksEnabled } from "../src/config/features"
import {
  EmailPaylinkUnavailableError,
  assertEmailPaylinkActionAllowed,
  assertFragmentActionAllowed,
  emailPaylinkActionsBlocked,
  emailPaylinkUiEnabled,
  fragmentActionsBlocked,
  fragmentFlavor,
} from "../src/features/paylink/paylinkUiPolicy"

const escrowTagSecret = Point.fromString(
  "0x00000000000000000000000000000000000000000000000000000000000000010000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c",
)
const fragment = (paylinkType: "paylinkDirect" | "paylinkEmail") =>
  encodePaylinkInline({
    secret: new Fr(0x11n),
    paylinkType,
    classId: new Fr(0x22n),
    chainId: 31337,
    fallbackKeyHash: new Fr(0x23n),
    rollupVersion: 1,
    escrowTagSecret,
  })

describe("paylinkUiPolicy", () => {
  it("ships email paylinks off, as a checked-in value", () => {
    expect(emailPaylinksEnabled).toBe(false)
    expect(emailPaylinkUiEnabled()).toBe(false)
  })

  it("blocks the email flavor only; direct, zk and unknown flavors pass", () => {
    expect(emailPaylinkActionsBlocked("email")).toBe(true)
    expect(emailPaylinkActionsBlocked("direct")).toBe(false)
    expect(emailPaylinkActionsBlocked("zk")).toBe(false)
    expect(emailPaylinkActionsBlocked(undefined)).toBe(false)
    expect(() => assertEmailPaylinkActionAllowed("direct")).not.toThrow()
    expect(() => assertEmailPaylinkActionAllowed("email")).toThrow(EmailPaylinkUnavailableError)
  })

  it("reads a fragment's flavor off its paylink type, and lets a fragment that does not decode through", () => {
    expect(fragmentFlavor(fragment("paylinkEmail"))).toBe("email")
    expect(fragmentFlavor(fragment("paylinkDirect"))).toBe("direct")
    expect(fragmentFlavor("not-a-link")).toBeUndefined()
    expect(fragmentActionsBlocked(fragment("paylinkEmail"))).toBe(true)
    expect(fragmentActionsBlocked(fragment("paylinkDirect"))).toBe(false)
    expect(fragmentActionsBlocked("not-a-link")).toBe(false)
    expect(() => assertFragmentActionAllowed(fragment("paylinkEmail"))).toThrow(
      "Email paylinks are unavailable in this wallet.",
    )
    expect(() => assertFragmentActionAllowed(fragment("paylinkDirect"))).not.toThrow()
  })
})
