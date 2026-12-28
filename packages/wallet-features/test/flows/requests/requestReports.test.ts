// @vitest-environment node
/** A payer with no account reports on the link's voucher, so a link with none has to say so. */
import { expect, it } from "vitest"
import {
  createOperations,
  createProver,
  fixed,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import { UnknownRailError } from "@obsidion/sdk"
import { requestReports } from "../../../src/flows/requests/requestReports"
import type { ShortLinkSession } from "../../../src/flows/requests/shortLinks"

it("fails a visitor's report as having no voucher where the deployment has none", async () => {
  const operations = createOperations({ db: openDatabase(memoryBackend()), now: () => 0 })
  const session = {
    operations,
    wallet: fixed("wallet", {}),
    contractService: fixed("contractService", {}),
    account: null,
    page: {
      now: () => 0,
      prover: createProver({ now: () => 0 }),
      platform: { passkey: { isCancelled: () => false } },
      sponsors: {
        rail: async () => {
          throw new UnknownRailError("voucher", ["registered"])
        },
      },
    },
  } as unknown as ShortLinkSession
  const report = { requestId: `0x${"0a".repeat(32)}`, requesterTag: "alice" }
  await expect(requestReports(session).paidAnotherWay(report, 2)).rejects.toMatchObject({
    code: "paylink.voucherSpent",
  })
  // Nothing was sent, so it leaves no record and the payer can try again.
  expect(operations.view.get().records).toEqual([])
})
