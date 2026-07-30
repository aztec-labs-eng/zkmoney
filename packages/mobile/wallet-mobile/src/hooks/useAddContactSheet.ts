import { useCallback } from "react"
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

/** Front-core add-contact sheet bound to the app's Registry tag resolution. The native sheet view
 *  submits an RN synthetic event; this wrapper unwraps `nativeEvent` for the platform-neutral core. */
export function useAddContactSheet(args: UseAddContactSheetArgs) {
  const core = useAddContactSheetCore({ ...args, resolveTag: resolveTagViaRegistry })
  const submitCore = core.sheetProps.onSubmit
  const onSubmit = useCallback(
    (event: { nativeEvent: { tag: string; name: string } }) => submitCore(event.nativeEvent),
    [submitCore],
  )
  return { ...core, sheetProps: { ...core.sheetProps, onSubmit } }
}
