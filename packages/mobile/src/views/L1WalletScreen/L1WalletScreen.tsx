import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { Button, ChatHeader, NoticeRow } from "@obsidion/mobile-ds"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import {
  shortAddress,
  l1WalletAt,
  l1WalletChat,
  l1WalletNamed,
  l1WalletToSave,
} from "../../logic/withdraw/withdraw"
import { ChatList } from "../ChatList/ChatList"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import type { Renamed } from "../RenameSheet/RenameSheet"
import { copy } from "./L1WalletScreen.copy"

interface Props {
  engine: EngineClient
  account: WalletAccount
  /** The wallet's address. */
  address: string
  onBack(): void
  onSend(address: string): void
  /** Opens the rename sheet, which names the wallet. */
  onRename(renamed: Renamed): void
  /** Opens a withdrawal's detail sheet. */
  onOpen(item: ActivityItem): void
}

/**
 * An Ethereum wallet, as a contact page: its name, the withdrawals to it, and Send. A wallet the
 * user has not saved offers Save wallet, as a person's page offers Add contact.
 */
export function L1WalletScreen({
  engine,
  account,
  address,
  onBack,
  onSend,
  onRename,
  onOpen,
}: Props) {
  const saved = l1WalletAt(account.contacts?.l1Wallets, address)
  const toSave = l1WalletToSave(account.contacts, account.activity?.ensNames, address)
  const short = shortAddress(address)
  const { name } = l1WalletNamed(account.contacts?.l1Wallets, account.activity?.ensNames, address)
  const me = { name: account.tag ?? contactsCopy.me }
  const chat = l1WalletChat(account.activity?.items ?? [], address, Date.now())
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()

  const save = async () => {
    if (!toSave || saving) return
    setSaving(true)
    setFailure(undefined)
    const reply = await engine.request("renameL1Wallet", toSave)
    // On a save the notice keeps Saving… until the saved wallet reaches the page and hides it.
    if (reply.ok) return
    setSaving(false)
    setFailure(reply.failure)
  }

  return (
    <>
      <ChatHeader
        title={name ?? short}
        subtitle={name ? short : copy.l1Wallet}
        backLabel={copy.back}
        onBack={onBack}
        actionsLabel={copy.actions}
        rename={
          saved || chat.length > 0
            ? {
                label: copy.rename,
                onPress: () => onRename({ kind: "l1Wallet", address, name: saved?.name ?? "" }),
              }
            : undefined
        }
      />
      {toSave && (
        <NoticeRow
          label={copy.unsaved.title}
          action={saving ? copy.unsaved.saving : copy.unsaved.save}
          disabled={saving}
          onPress={() => void save()}
        />
      )}
      {toSave && failure && (
        <FailureMessage failure={failure} words={copy.errors.saveFailed} reports={engine.reports} />
      )}
      <ChatList chat={chat} me={me} them={me} onOpen={onOpen} />
      <Button title={copy.send} onPress={() => onSend(address)} />
    </>
  )
}
