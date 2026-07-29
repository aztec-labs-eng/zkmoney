import { useAddContactSheet as useAddContactSheetCore, type Contact } from "@obsidion/front-core"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"

interface AddContactResponse {
  success: boolean
  errors?: string
}

interface UseAddContactSheetArgs {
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

/** Front-core add-contact sheet bound to the app's Registry tag resolution. */
export function useAddContactSheet(args: UseAddContactSheetArgs) {
  return useAddContactSheetCore({ ...args, resolveTag: resolveTagViaRegistry })
}
