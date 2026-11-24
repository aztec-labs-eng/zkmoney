import { useMemo, useState } from "react"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  decodeLinkFragment,
  type DonationLink,
  LinkKind,
  resolveShortDonation,
} from "@obsidion/sdk"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useSession } from "../../session/session"
import { useShortLinkLookup } from "../shortLinks"

export type DonationLinkState =
  | { status: "finding" }
  | { status: "unreadable" }
  | { status: "ready"; link: DonationLink }

/**
 * The donation a `/d/<code>` stands for, looked up on chain until its announce tx lands. A browser
 * with no account reads the bundled locator class.
 */
export function useDonationLink(code: string | undefined, node: AztecNode): DonationLinkState {
  const { contractService, page } = useSession()
  const contracts = useStore(contractService, serviceStatus) === "ready"
  const seed = useMemo(() => {
    const decoded = code ? decodeLinkFragment(code) : undefined
    return decoded?.kind === LinkKind.Donation ? decoded.seed : undefined
  }, [code])
  const [link, setLink] = useState<{ seed: Uint8Array; link: DonationLink }>()
  const stub = page.loaders.donationLink
  const resolve = useMemo(
    () =>
      seed &&
      (async () =>
        stub
          ? stub(seed)
          : resolveShortDonation(
              { node, ...(contracts ? { contractService: await contractService.ready() } : {}) },
              seed,
            )),
    [seed, stub, node, contracts, contractService],
  )
  useShortLinkLookup(resolve, (found) => seed && setLink({ seed, link: found }))
  if (!seed) return { status: "unreadable" }
  return link?.seed === seed ? { status: "ready", link: link.link } : { status: "finding" }
}

/** `$12,480`: whole dollars of the withdrawal token, cents dropped. */
export function wholeUsd(atomic: bigint): string {
  const dollars = atomic / 10n ** BigInt(DEFAULT_DECIMALS)
  return `$${dollars.toLocaleString("en-US")}`
}
