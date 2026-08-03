import { useInlineAddContact as useInlineAddContactCore, type Contact } from "@obsidion/front-core"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"

export type {
  InlineResolveStatus,
  InlineResolveResult,
  InlineAddedContact,
} from "@obsidion/front-core"

interface AddContactResponse {
  success: boolean
  errors?: string
}

interface UseInlineAddContactArgs {
  addContact: (
    name: string,
    address: string,
    email?: string,
    verified?: boolean,
    tag?: string,
  ) => Promise<AddContactResponse>
  getContacts: () => Promise<Contact[]>
  refreshContacts: () => Promise<void>
  ownTag?: string
}

/** Front-core inline add-contact pipeline bound to the app's Registry tag resolution. */
export function useInlineAddContact(args: UseInlineAddContactArgs) {
  return useInlineAddContactCore({ ...args, resolveTag: resolveTagViaRegistry })
}
