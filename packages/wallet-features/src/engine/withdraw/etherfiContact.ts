/** The saved ether.fi Cash contact: its provider slug and name, and the save that keeps its address. */
import { bestEffort } from "@obsidion/core/errors"
import {
  updateSavedL1WalletContact,
  upsertSavedL1WalletContact,
  type Contacts,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"

/** Provider slug of the saved ether.fi Cash address; a real slug, so it never collapses into a manual row. */
export const ETHERFI_PROVIDER = "etherfi"

export const ETHERFI_CONTACT_NAME = "ether.fi Cash"

/**
 * Keeps the address as the ether.fi Cash contact, so the next withdrawal starts from it. One
 * replacing a saved address rewrites that row, so the old address does not come back as the
 * default; a rewrite the store refuses (the address already names another row) saves afresh.
 */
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
