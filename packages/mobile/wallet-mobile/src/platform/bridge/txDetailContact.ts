import { isZeroAddress } from "@obsidion/front-core"
import type { NativeTxDetailDTO, NativeTxContactPayload } from "../../../modules/native-ui"
import type { ContactRow } from "../../hooks/useContactsDirectory"
import { avatarColorsForTag } from "../../utils/avatarColors"

/**
 * Strips the display formatting `@${tag}.zk.money` produces back to a bare
 * tag the contacts directory's `lookup(idOrTag)` indexes on. Returns the
 * original input unchanged when no formatting is detected — handy for
 * counterparty strings that are already bare (e.g. names or addresses).
 */
function bareTagFromCounterparty(counterparty: string): string {
  let bare = counterparty.trim()
  if (bare.startsWith("@")) bare = bare.slice(1)
  if (bare.endsWith(".zk.money")) bare = bare.slice(0, -".zk.money".length)
  return bare
}

/**
 * Resolves a tx-row counterparty value (which may be an L1/L2 address,
 * a bare tag like `"alice"`, or a decorated tag like `"@alice.zk.money"`)
 * to a saved contact row. Used by `resolveContactAvatar` in the home and
 * activity tabs so the list-row avatar matches the tx-details hero.
 *
 * Strategy: address-keyed scan first (catches L1 + L2 saved contacts),
 * then `lookup(bareTag)` after stripping `@` and `.zk.money` decoration,
 * then the raw value as a final fallback. Returns `undefined` when no
 * saved contact matches.
 */
export function resolveContactByCounterparty(
  value: string,
  directory: TxContactDirectory & {
    lookupByAddress: (address: string) => ContactRow | undefined
  },
): ContactRow | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const needle = trimmed.toLowerCase()
  // Full contacts scan (includes L1 — `lookupByAddress` filters L1 out
  // by design for the activity feed, which would otherwise miss
  // deposit/withdrawal counterparties here).
  const byAddr = directory.contacts.find((c) => c.address.toLowerCase() === needle)
  if (byAddr) return byAddr
  const bare = bareTagFromCounterparty(trimmed)
  return directory.lookup(bare) ?? directory.lookup(trimmed)
}

/**
 * Subset of `useContactsDirectory`'s return shape that the tx-detail
 * enrichment needs. Accepting the raw `contacts` array lets us scan L1
 * AND L2 entries by address — `lookupByAddress` deliberately skips L1
 * rows for the activity-feed use case, which would otherwise leave
 * deposit/withdrawal heroes contact-less.
 */
export interface TxContactDirectory {
  contacts: ContactRow[]
  lookup: (idOrTag: string) => ContactRow | undefined
}

/**
 * Best-effort lookup for the contact attached to a tx row's counterparty.
 * Tries three resolution strategies in order:
 *   1. address-keyed lookup against the full `contacts` list (includes L1
 *      so deposit/withdrawal heroes resolve to the linked-wallet contact —
 *      `lookupByAddress` on the directory skips L1 by design and would
 *      otherwise return `undefined` here)
 *   2. bare-tag lookup (strip `@` and `.zk.money` from the display string,
 *      then index by tag)
 *   3. raw counterparty lookup (for already-bare display labels — e.g.
 *      `transformTransactions` writes the resolved tag without the
 *      `@…zk.money` decoration)
 * Returns `undefined` when no match exists — the SwiftUI side then keeps
 * the legacy icon hero (no contact identity card, no profile sheet).
 */
export function resolveContactForTx(
  counterparty: string,
  counterpartyAddress: string | undefined,
  directory: TxContactDirectory,
): ContactRow | undefined {
  if (counterpartyAddress) {
    const needle = counterpartyAddress.toLowerCase()
    const byAddr = directory.contacts.find((c) => c.address.toLowerCase() === needle)
    if (byAddr) return byAddr
  }
  const bare = bareTagFromCounterparty(counterparty)
  return directory.lookup(bare) ?? directory.lookup(counterparty)
}

/**
 * Projects a `ContactRow` to the wire shape expected by
 * `NativeTxDetailDTO.contact` (the SwiftUI side decodes it via the shared
 * `ContactPayloadDTO`).
 */
export function contactRowToTxContactPayload(row: ContactRow): NativeTxContactPayload {
  return {
    id: row.id,
    name: row.name,
    // For L2 contacts the tag wears the `@…zk.money` suffix so the sheet
    // matches the contact-detail screen; L1 rows carry the truncated
    // address as the handle (already formatted in `contactRowFromEntry`).
    tag: row.addressKind === "ethereum-l1" ? row.tag : `@${row.tag}.zk.money`,
    address: row.address,
    addressKind: row.addressKind,
    provenance: row.provenance,
    avatarColorHex: avatarColorsForTag(row.id),
  }
}

/**
 * Convenience wrapper — attaches `contact` and a Figma-style
 * `heroSubtitleOverride` to a tx-detail DTO when the counterparty
 * resolves. Returns a shallow copy so callers can pass the result
 * straight into `setSelectedTx(...)`.
 */
/**
 * A meaningful, user-recognisable wallet label — i.e. not empty and not the
 * generic "External Wallet" placeholder the deposit path writes when no wallet
 * name / saved label is known. Mirrors front-core's `isUserLabel` (the dedup
 * source of truth in `ContactStorage`) and the SwiftUI `isUserWalletLabel`, so
 * the deposit row, the tx-detail, and the hero agree on when a saved label
 * exists. Kept as a self-contained leaf (rather than importing front-core's copy)
 * to avoid a cross-package runtime value dependency for a one-line predicate;
 * keep the rule identical across the three layers.
 */
export function isRealWalletLabel(name: string | undefined): boolean {
  return !!name && name.trim() !== "" && name.trim() !== "External Wallet"
}

export function enrichTxDetailWithContact(
  detail: NativeTxDetailDTO,
  counterpartyAddress: string | undefined,
  directory: TxContactDirectory,
): NativeTxDetailDTO {
  // A mint-funded deposit's counterparty is the zero address. It must never
  // resolve to a contact (a stale zero-address "External Wallet" entry could
  // otherwise re-attach the placeholder name + raw zero address to the hero,
  // undoing the "Faucet" label the deposit DTO already carries). Skip enrichment.
  if (isZeroAddress(counterpartyAddress)) return detail
  const row = resolveContactForTx(detail.counterparty, counterpartyAddress, directory)
  if (!row) return detail
  const enriched: NativeTxDetailDTO = {
    ...detail,
    contact: contactRowToTxContactPayload(row),
    heroSubtitleOverride: heroSubtitleForKind(detail.kind, row.name),
  }
  // A deposit's record only carries the auto wallet name / "External Wallet";
  // when the funding wallet resolves to a *labelled* L1 contact, render the
  // deposit with the same info rows as the matching withdrawal-to-L1 (which
  // already carries `recipientAlias`): a "Linked Wallet" row holding the saved
  // label in place of "Account", and without the deposit-only "Status" row
  // (the status badge at the foot of the detail card already conveys it). The
  // SwiftUI hero is fixed separately (identityValue prefers `contact.name` for
  // L1); this keeps the textual counterparty + info rows consistent.
  if (detail.kind === "deposit" && row.addressKind === "ethereum-l1" && isRealWalletLabel(row.name)) {
    const mirroredRows = (enriched.infoRows ?? [])
      .filter((r) => r.label !== "Status")
      .map((r) =>
        r.label === "Account"
          ? { label: "Linked Wallet", value: row.name, opensExplorer: true }
          : r,
      )
    return { ...enriched, counterparty: row.name, infoRows: mirroredRows }
  }
  return enriched
}

function heroSubtitleForKind(kind: NativeTxDetailDTO["kind"], name: string): string {
  switch (kind) {
    case "transferSent":
      return `Sent to ${name}`
    case "transferReceived":
      return `Received from ${name}`
    case "deposit":
      return `Deposited from ${name}`
    case "withdrawal":
      return `Withdrew to ${name}`
    case "paylink":
      return `Payment link for ${name}`
  }
}
