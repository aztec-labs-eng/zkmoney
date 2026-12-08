import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Button, ChatHeader } from "@obsidion/mobile-ds"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import type { WalletAccount } from "../../logic/engineClient/engineClient"
import {
  shortAddress,
  l1WalletAt,
  l1WalletChat,
  l1WalletNamed,
} from "../../logic/withdraw/withdraw"
import { ChatList } from "../ChatList/ChatList"
import type { Renamed } from "../RenameSheet/RenameSheet"
import { copy } from "./L1WalletScreen.copy"

interface Props {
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

/** A saved Ethereum wallet, as a contact page: its name, the withdrawals to it, and Send. */
export function L1WalletScreen({ account, address, onBack, onSend, onRename, onOpen }: Props) {
  const saved = l1WalletAt(account.contacts?.l1Wallets, address)
  const short = shortAddress(address)
  const { name } = l1WalletNamed(account.contacts?.l1Wallets, account.activity?.ensNames, address)
  const me = { name: account.tag ?? contactsCopy.me }
  const chat = l1WalletChat(account.activity?.items ?? [], address, Date.now())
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
      <ChatList chat={chat} me={me} them={me} onOpen={onOpen} />
      <Button title={copy.send} onPress={() => onSend(address)} />
    </>
  )
}
