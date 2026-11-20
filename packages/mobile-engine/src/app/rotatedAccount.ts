// A rotated account on this page (docs/mobile/README.md, "Fees").
import { WalletError } from "@obsidion/core/errors"
import { RegistrationPendingError } from "@obsidion/front-core/headless"
import type { ClaimSponsorContext } from "@obsidion/sdk"

/**
 * The context a rotated account's batch rides, as front-core's picker found it, while the account
 * holds the rail's note itself. An account whose key set lists more than one passkey has rotated,
 * and its subscription can sit on its previous single-key account, which the web wallet pays
 * through and this page does not open. Where the account holds no note of its own, the page
 * refuses before anything is signed rather than subscribe it again.
 */
export async function ownNoteOnly(
  picked: Promise<ClaimSponsorContext>,
): Promise<ClaimSponsorContext> {
  const refused = (cause?: unknown) =>
    new WalletError(
      "account.rotated",
      "the account lists more than one passkey and holds no note of its own",
      {
        cause,
      },
    )
  let sponsor: ClaimSponsorContext
  try {
    sponsor = await picked
  } catch (e) {
    if (e instanceof RegistrationPendingError) throw refused(e)
    throw e
  }
  if (sponsor.subscribe) throw refused()
  return sponsor
}
