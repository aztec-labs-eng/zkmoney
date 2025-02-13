import { useState } from "react"
import {
  NavBar,
  Header,
  DappExplorer,
  AddressBook,
  Settings,
  AssetDetails,
  Transactions,
  Home,
  Footer,
  UnlockWithPasskey,
  NoteDiscovery,
} from "src/components"
import { useAccountContext, useAssetContext, useUIConfigContext } from "src/contexts"
import cn from "classnames"
import GetInfo from "src/components/GetInfo"
import { InitializeApp } from "src/components/InitializeApp"

export function Main() {
  const { showWebAuthnModal } = useAccountContext()
  const { selectedAsset, saveSelectedAsset } = useAssetContext()
  const { isHeaderOpen, isDarkMode, selectedAction, selectedPage, updateSelectedAction } =
    useUIConfigContext()
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)

  return (
    // InitializeApp only deploys fee juice in local development
    <InitializeApp>
      <div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
        <UnlockWithPasskey opened={showWebAuthnModal} />
        {/* Nav bar at left side */}
        <NavBar
          isSidebarOpen={isSidebarOpen}
          setIsSidebarOpen={setIsSidebarOpen}
          saveSelectedAsset={saveSelectedAsset}
        />
        {/* Main Content */}
        <div
          className={cn(
            "flex-1 flex flex-col",
            isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
          )}
        >
          {/* Header */}
          {isHeaderOpen === true && (
            <Header isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} />
          )}
          <div className="flex flex-col h-full">
            {/* Content */}

          {!selectedPage && <Home />}
          {selectedPage === "transactions" && <Transactions />}
          {selectedPage === "apps" && <DappExplorer />}
          {selectedPage === "addressbook" && <AddressBook />}
          {selectedPage === "settings" && <Settings />}
          {selectedPage === "note_discovery" && <NoteDiscovery />}
          {selectedPage === "getinfo" && <GetInfo />} 
        </div>
        <Footer isDarkMode={isDarkMode} />

          {(selectedAsset || selectedAction === "receive") && (
            <>
              <div
                className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
                onClick={() => {
                  saveSelectedAsset(undefined)
                  updateSelectedAction(undefined)
                }}
              />
              <AssetDetails
                onClose={() => {
                  saveSelectedAsset(undefined)
                  updateSelectedAction(undefined)
                }}
              />
            </>
          )}
        </div>
      </div>
     </InitializeApp>
  )
}
