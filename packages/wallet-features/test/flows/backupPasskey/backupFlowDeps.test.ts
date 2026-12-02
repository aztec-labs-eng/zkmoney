// @vitest-environment node
/** The signed change a backup's move may act on, as this session holds it. */
import { describe, expect, it } from "vitest"
import { signedChangeFor } from "../../../src/flows/backupPasskey/backupFlowDeps"

describe("signedChangeFor", () => {
  it("refuses a record that holds no signed change", () => {
    expect(() => signedChangeFor(undefined, "aa".repeat(64))).toThrow(
      expect.objectContaining({ code: "backupPasskey.changeUnsigned" }),
    )
  })
})
