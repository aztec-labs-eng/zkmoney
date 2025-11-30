import { useState } from "react"
import { useAztecContext, useNoteDiscovery } from "@obsidion/front-core"
import { useNoteVisibility } from "src/hooks"
import { AccountsManager, AccountCreate } from "src/components"
import { Header } from "./noteDiscovery/Header"
import { NotesSection } from "./noteDiscovery/NotesSection"
import { RefreshButton } from "./noteDiscovery/RefreshButton"
import { LoadingState } from "./noteDiscovery/LoadingState"

export function NoteInfo() {
  const { isVisible, shouldRefetch, resetRefetchFlag } = useNoteVisibility()
  const { obsidionWallet } = useAztecContext()
  const { notes, isLoading, error, handleRefresh, tokenService, obsidionAccount } =
    useNoteDiscovery({
      isVisible,
      shouldRefetch,
      onRefetchComplete: resetRefetchFlag,
    })

  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState(false)

  if (!obsidionWallet) {
    return <LoadingState message="Loading wallet..." />
  }

  if (!tokenService) {
    return <LoadingState message="Loading account service..." />
  }

  if (error) {
    return <LoadingState message={error} />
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
