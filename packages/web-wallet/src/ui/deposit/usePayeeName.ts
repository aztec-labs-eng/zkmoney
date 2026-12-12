import { useStore } from "@obsidion/front-core/react"
import { payeeName } from "@obsidion/wallet-features/contacts/contactsView"
import { contactBook } from "../../session/contacts"
import { useSession } from "../../session/session"

/** A payee's tag as the wallet shows it: the name the account saved for it, else the @tag. */
export function usePayeeName(tag: string): string
export function usePayeeName(tag: string | undefined): string | undefined
export function usePayeeName(tag: string | undefined): string | undefined {
  const { records } = useStore(contactBook(useSession()))
  return tag === undefined ? undefined : payeeName(records, tag)
}
