import { useState } from "react"
import {
  SideMenuBar,
  Header,
  DappExplorer,
  AddressBook,
  Settings,
  AssetDetails,
  Transactions,
  Home,
  NoteDiscovery,
} from "src/components"
import { useThemeContext } from "src/contexts/Theme"
import { useAssetContext } from "src/contexts/useAssetContext"
import { Action, useAccountContext, useConfigContext } from "src/contexts"
import cn from "classnames"
import { UnlockWithPasskey } from "src/components/modals/UnlockWithPasskey"
import { Footer } from "src/components/Footer"
import GetInfo from "src/components/GetInfo"

export function Main() {
  const { showWebAuthnModal } = useAccountContext()
  const { selectedAsset, setSelectedAsset } = useAssetContext()
  const { isDarkMode } = useThemeContext()
  const { selectedAction, selectedPage, updateSelectedAction, isAssetAction } = useConfigContext()

  console.log("selectedAction: ", selectedAction)
  console.log("selectedPage: ", selectedPage)

  const [isSidebarOpen, setIsSidebarOpen] = useState(true)

  return (
    <div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
      <UnlockWithPasskey opened={showWebAuthnModal} />
      {/* Sidebar */}
      <SideMenuBar
        isSidebarOpen={isSidebarOpen}
        setIsSidebarOpen={setIsSidebarOpen}
        setSelectedAsset={setSelectedAsset}
      />
      {/* Main Content */}
      <div
        className={cn(
          "flex-1 flex flex-col",
          isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
        )}
      >
        {/* Header */}
        <Header isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} />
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

        {(selectedAsset || isAssetAction(selectedAction ?? "")) && (
          <>
            <div
              className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
              onClick={() => {
                setSelectedAsset(undefined)
                updateSelectedAction(undefined)
              }}
            />
            <AssetDetails
              selectedMethod={selectedAction ?? ""}
              setSelectedMethod={(method) => updateSelectedAction(method as Action)}
              onClose={() => {
                setSelectedAsset(undefined)
                updateSelectedAction(undefined)
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}
