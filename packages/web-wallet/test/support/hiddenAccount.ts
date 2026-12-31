import { hideOwnAccount, type L1ExitChannel, type L1Exits } from "@obsidion/front-core"
import type { Address, Hex } from "viem"
import { vi } from "vitest"

/** Exits whose every send resolves to `hash`, and which hide `account` as the page's own do. */
export function exitsHiding(account: Address, hash: Hex, viaHelperPage: boolean): L1Exits {
  const channel = (target: Address): L1ExitChannel => ({
    target,
    sendTransaction: async () => hash,
    waitForReceipt: async () => true,
  })
  return hideOwnAccount(
    {
      viaHelperPage: () => viaHelperPage,
      walletChannel: async () => channel(`0x${"c0".repeat(20)}`),
      helperPageChannel: ({ destination }) => channel(destination),
      helperPageTransfer: async () => hash,
    },
    async () => account,
  )
}

/** Sends the page's `l1` over `exits`. */
export function sendOver(l1: L1Exits, exits: L1Exits) {
  vi.spyOn(l1, "viaHelperPage").mockImplementation(exits.viaHelperPage)
  vi.spyOn(l1, "walletChannel").mockImplementation(exits.walletChannel)
  vi.spyOn(l1, "helperPageChannel").mockImplementation(exits.helperPageChannel)
}
