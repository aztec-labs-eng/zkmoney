import React, { useState } from "react"
import { AccountsManager } from "./modals/AccountsManager"
import { AccountCreate } from "./modals/AccountCreate"
import { useNoteDiscovery } from "../hooks/useNoteDiscovery"
import { LoadingState } from "./NoteDiscovery/LoadingState"
import { RefreshButton } from "./NoteDiscovery/RefreshButton"
import { NotesSection } from "./NoteDiscovery/NotesSection"
import { Header } from "./NoteDiscovery/Header"

export function NoteDiscovery() {
  const {
    notes,
    isLoading,
    error,
    handleRefresh,
    handleSwitchAccount,
    pxe,
    tokenService,
    obsidionAccount,
  } = useNoteDiscovery()

  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState(false)

  if (!pxe) {
    return <LoadingState message="Loading PXE service..." />
  }

  if (!tokenService) {
    return <LoadingState message="Loading account service..." />
  }

  if (error) {
    return <LoadingState message={error} />
  }

  const handleAccountSwitch = async (newAccountIndex: number) => {
    await handleSwitchAccount(newAccountIndex)
    setAccountSwitchModalOpen(false)
  }

  return (
    <div
      id="note-discovery-container"
      className="w-full min-h-screen px-4 py-6 bg-white dark:bg-gray-900"
    >
      <div className="max-w-7xl mx-auto">
        <Header
          obsidionAccount={obsidionAccount}
          onSwitchAccount={() => setAccountSwitchModalOpen(true)}
        />

        <AccountsManager
          opened={accountSwitchModalOpen}
          onClose={() => setAccountSwitchModalOpen(false)}
          onSwitch={handleAccountSwitch}
          onAddAccount={() => {
            setAccountSwitchModalOpen(false)
            setAccountCreateModalOpen(true)
          }}
          onDeleteAccount={async () => {}}
        />

        <AccountCreate
          opened={accountCreateModalOpen}
          onClose={() => setAccountCreateModalOpen(false)}
        />

        <RefreshButton isLoading={isLoading} onRefresh={handleRefresh} />

        <div className="space-y-8">
          <NotesSection
            title="Known Notes"
            notes={notes}
            isLoading={isLoading}
            filterFn={(note) => note.tokenName !== "Unknown Token"}
          />

          <NotesSection
            title="Unknown Notes"
            notes={notes}
            isLoading={isLoading}
            filterFn={(note) => note.tokenName === "Unknown Token"}
          />
        </div>
      </div>
    </div>
  )
}
