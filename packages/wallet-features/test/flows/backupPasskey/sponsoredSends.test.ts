// @vitest-environment node
/** The wallet's node as the backup move's outcome reads it. */
import type { ObsidionWallet } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { walletOutcomeNode } from "../../../src/flows/backupPasskey/sponsoredSends"

describe("walletOutcomeNode", () => {
  it("refuses chain time when the node returns no finalized block", async () => {
    const wallet = { node: { getBlockData: async () => undefined } } as unknown as ObsidionWallet
    await expect(walletOutcomeNode(wallet).finalizedTimestampMs()).rejects.toMatchObject({
      code: "node.blockUnread",
    })
  })
})
