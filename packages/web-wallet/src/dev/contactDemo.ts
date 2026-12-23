import type { Contact, Page, RegistryTagResolution } from "@obsidion/front-core"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { DemoMode } from "./demoFlag"
import { delay } from "./delay"
import { demoContacts } from "./demoFixtures"

/** A tag at the length limit, still on a retired rollup. */
export const LONG_STALE_TAG = "mslongtag".padEnd(MAX_TAG_LENGTH, "x")

export function longDemoContacts(): Contact[] {
  return [
    ...demoContacts(),
    {
      name: "Alexandria's long contact identity",
      address: `0x${"19".repeat(32)}`,
      tag: "alexandria".padEnd(MAX_TAG_LENGTH, "a"),
    },
    { name: LONG_STALE_TAG, address: `0x${"1a".repeat(32)}`, tag: LONG_STALE_TAG },
    {
      name: "Savings wallet shared with the household for long-term expenses",
      address: `0x${"19".repeat(20)}`,
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "rainbow", provenance: "saved-recipient", userLabeled: true },
    },
    ...Array.from(
      { length: 18 },
      (_, i): Contact => ({
        name: `Contact ${i + 1}`,
        tag: `friend${i + 1}`,
        address: `0x${(100 + i).toString(16).padStart(64, "0")}`,
      }),
    ),
  ]
}

/**
 * Local registry responses, after a latency on `clock`; persistence and fresh-verification
 * decisions remain real.
 */
export async function demoContactResolution(
  demo: Pick<DemoMode, "firstTime">,
  tag: string,
  fresh: boolean,
  clock: Pick<Page, "now" | "seconds">,
): Promise<RegistryTagResolution> {
  await delay(clock, tag === "slowfriend" ? 2200 : fresh ? 900 : 450)
  if (fresh && tag === "retryfriend" && demo.firstTime("retryVerification"))
    throw new WalletError("contact.unavailable", "Demo verification unavailable")
  if (tag === "dmitri" || tag === LONG_STALE_TAG) return { status: "staleRollup" }
  if (!["newfriend", "slowfriend", "retryfriend", "mismatchfriend"].includes(tag))
    return { status: "notFound" }
  return {
    status: "resolved",
    account: "0x00000000000000000000000000000000000000aa",
    l2Address: `0x${(fresh && tag === "mismatchfriend" ? "16" : "17").repeat(32)}`,
    rollupId: "1",
    sipaStealthPublicKey: { x: 1n, y: 2n },
    bootstrapOwner: "0x00000000000000000000000000000000000000b0",
  }
}
