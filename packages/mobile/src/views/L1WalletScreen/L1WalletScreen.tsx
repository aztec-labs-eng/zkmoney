import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { Button, ChatHeader } from "@obsidion/mobile-ds"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { shortAddress, l1WalletAt, l1WalletChat } from "../../logic/withdraw/withdraw"
import { ChatList } from "../ChatList/ChatList"
import { RenameForm } from "../RenameForm/RenameForm"
import { copy } from "./L1WalletScreen.copy"

interface Props {
  engine: EngineClient
  account: WalletAccount
  /** The wallet's address. */
  address: string
  onBack(): void
  onSend(address: string): void
  /** Opens a withdrawal's detail sheet. */
  onOpen(item: ActivityItem): void
}

/** A saved Ethereum wallet, as a contact page: its name, the withdrawals to it, and Send. */
export function L1WalletScreen({ engine, account, address, onBack, onSend, onOpen }: Props) {
  const saved = l1WalletAt(account.contacts?.l1Wallets, address)
  const short = shortAddress(address)
  const name = saved?.name
  const me = { name: account.tag ?? contactsCopy.me }
  const chat = l1WalletChat(account.activity?.items ?? [], address, Date.now())
  /** The name being typed, while the rename form is open. */
  const [draft, setDraft] = useState<string>()
  const [renaming, setRenaming] = useState(false)
  const [problem, setProblem] = useState<EngineFailure>()

  const rename = async () => {
    if (draft === undefined || renaming) return
    setRenaming(true)
    setProblem(undefined)
    const reply = await engine.request("renameL1Wallet", { address, name: draft })
    setRenaming(false)
    if (reply.ok) setDraft(undefined)
    else setProblem(reply.failure)
  }

  return (
    <>
      <ChatHeader
        title={name ?? short}
        subtitle={name ? short : copy.l1Wallet}
        avatar={{ name: name ?? copy.l1Wallet }}
        backLabel={copy.back}
        onBack={onBack}
        rename={
          saved || chat.length > 0
            ? {
                label: copy.rename,
                onPress: () => {
                  setProblem(undefined)
                  setDraft(name ?? "")
                },
              }
            : undefined
        }
      />
      <ChatList chat={chat} me={me} them={me} onOpen={onOpen} />
      {draft === undefined ? (
        <Button title={copy.send} onPress={() => onSend(address)} />
      ) : (
        <RenameForm
          title={copy.rename}
          placeholder={copy.renameForm.placeholder}
          hint={fill(copy.renameForm.blankAddress, { address: short })}
          value={draft}
          onChange={setDraft}
          saving={renaming}
          problem={problem}
          reports={engine.reports}
          onSave={() => void rename()}
          onCancel={() => {
            setProblem(undefined)
            setDraft(undefined)
          }}
        />
      )}
    </>
  )
}
