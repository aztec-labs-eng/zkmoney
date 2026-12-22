import { describe, expect, it } from "vitest"
import { statusBadgeStyle } from "@obsidion/web-ds"
import { recoveryCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import copy from "../../../src/ui/parts/ActivityRow.copy"

describe("feed row badges", () => {
  it("styles every status a row can name", () => {
    for (const label of [...Object.values(copy.status), ...Object.values(recoveryCopy.badge)])
      expect(statusBadgeStyle(label), label).toBeDefined()
    expect(statusBadgeStyle(copy.status.paymentDetected)).not.toBe(
      statusBadgeStyle(copy.status.paid),
    )
  })
})
