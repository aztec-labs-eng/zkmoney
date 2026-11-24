import { TxInFlightError, signerKitOf, type Session } from "@obsidion/front-core"
import {
  encodeDonationLocatorPayload,
  type DonationLink,
  LinkKind,
  randomLinkKey,
} from "@obsidion/sdk"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { runOperation } from "@obsidion/wallet-features/operations/operations"
import { shortDonationUrl } from "@obsidion/wallet-features/engine/shortLinks"
import { fmt } from "../../lib/fmt"
import { announceCode, chainOutcome } from "@obsidion/wallet-features/engine/requests/shortRequest"
import copy from "./donationLinkCreation.copy"

/**
 * Publish a donation link under a fresh key: one sponsored announce, no passkey. Resolves to its
 * short URL once the chain includes it.
 */
export async function publishDonationLink(session: Session, link: DonationLink): Promise<string> {
  const key = randomLinkKey()
  const bytes = encodeDonationLocatorPayload(link)
  const operationId = `donation-link_${crypto.randomUUID()}`
  const summary = fmt(copy.summary, { title: link.title })
  try {
    await runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId, flow: "donation-link", summary },
      async (op) => {
        const kit = await signerKitOf(session)
        await announceCode({ session, ...kit }, key, bytes, op, LinkKind.Donation)
      },
    )
  } catch (e) {
    if (!(e instanceof TxInFlightError)) throw e
    await chainOutcome(session.operations, operationId)
  }
  return shortDonationUrl(session.page.platform.links, key.seed)
}
