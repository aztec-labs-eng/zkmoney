import { bestEffort } from "@obsidion/core/errors"
import {
  ETHERFI_CONTACT_NAME,
  ETHERFI_PROVIDER,
  updateSavedL1WalletContact,
  upsertSavedL1WalletContact,
  type Contacts,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"

export async function saveEtherfiAddress(
  contacts: Pick<Contacts, "updateL1WalletContact" | "upsertL1WalletContact">,
  address: Address,
  previous?: Address,
): Promise<void> {
  if (previous && previous.toLowerCase() !== address.toLowerCase()) {
    const rewritten = await bestEffort(
      "unknown",
      updateSavedL1WalletContact(contacts, {
        originalAddress: previous,
        provider: ETHERFI_PROVIDER,
        address,
        name: ETHERFI_CONTACT_NAME,
      }).then(() => true),
    )
    if (rewritten) return
  }
  await upsertSavedL1WalletContact(contacts, {
    address,
    name: ETHERFI_CONTACT_NAME,
    provider: ETHERFI_PROVIDER,
  })
}
