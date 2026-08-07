/**
 * Mobile binding for the shared chat assembly in `@obsidion/front-core`. The
 * neutral `ChatMessage` / `ContactChatPayload` shapes are structurally
 * identical to the SwiftUI `NativeContactChatMessageDTO` / `NativeContactPayload`
 * prop types, so this wrapper only re-types and binds the L2 explorer.
 */

import {
  buildChatMessages as buildChatMessagesCore,
  buildContactPayload,
} from "@obsidion/front-core"
import type { BuildChatMessageSources, SelectedContact } from "@obsidion/front-core"
import type { NativeContactChatMessageDTO, NativeContactPayload } from "../../modules/native-ui"
import { l2ExplorerTxUrl } from "./explorer"

export type {
  BuildChatMessageSources,
  PaylinkChatItem,
  SelectedContact,
} from "@obsidion/front-core"
export { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"

export function buildNativeContactPayload(
  selectedContact: SelectedContact | null,
  avatarColorsForKey: (key: string) => [string, string],
): NativeContactPayload | null {
  return buildContactPayload(selectedContact, avatarColorsForKey)
}

export function buildChatMessages(
  selectedContact: SelectedContact | null,
  sources: BuildChatMessageSources = {},
): NativeContactChatMessageDTO[] {
  return buildChatMessagesCore(selectedContact, sources, l2ExplorerTxUrl)
}
