import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { payeeName } from "@obsidion/wallet-features/contactName"
import payCopy from "@obsidion/wallet-features/contacts/PayConfirmForm.copy"
import shareCopy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import splitCopy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { fill } from "../fill/fill.ts"
import { checkAmount, type Balance } from "./pay.ts"

/**
 * A request's words on its pay sheet, a split's share or not, as wallet-features' `sharePayWords`
 * gives the web's: "Pay {name}", by the name the person saved else the @tag, the share's or the
 * request's line, and Pay. The app can't bundle `sharePay`, whose amounts import core.
 */
export function shareWords(
  tag: string,
  request: { note?: string; splitShare?: true },
  contacts: EngineContacts | undefined,
) {
  const { note, splitShare } = request
  return {
    title: fill(shareCopy.payName, { name: payeeName(contacts?.all ?? [], tag) }),
    caption: splitShare
      ? note
        ? fill(splitCopy.yourShareOf, { note })
        : splitCopy.yourShare
      : note || undefined,
    pay: splitCopy.pay,
  }
}

/**
 * What a request link's pay sheet says of its requester, as the web's does: paying adds them to the
 * contacts, since the page's `send` saves its payee, while the book is read and holds nobody the
 * person saved under their @tag or at the link's account (`pin`). A contact's request says nothing.
 */
export function savesContact(
  contacts: EngineContacts | undefined,
  tag: string,
  pin: string | undefined,
): string | undefined {
  if (!pin || !contacts?.complete) return undefined
  const lower = tag.toLowerCase()
  const pinned = pin.toLowerCase()
  const saved = contacts.all.some(
    (c) =>
      !c.autoAdded && (c.tag.toLowerCase() === lower || c.address.toLowerCase().startsWith(pinned)),
  )
  return saved ? undefined : fill(payCopy.savesContact, { tag })
}

/**
 * Whether the balance pays a request's fixed `amount` now, so the pay sheet that Add money left opens
 * again. An unread balance pays nothing yet.
 */
export const covers = (amount: string, balance: Balance | undefined): boolean =>
  !!balance && checkAmount(amount, balance) === "ok"
