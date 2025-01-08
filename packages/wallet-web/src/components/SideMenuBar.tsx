import { useEffect, useState } from "react"
import { Asset } from "src/utils/types"
import { Settings, LayoutGrid, Book, Home, History, Notebook, Info, ChevronRight, ChevronLeft } from "lucide-react"
import { ArrowLeft } from "lucide-react"
import { obsidionLogoDark, obsidionLogoLight } from "src/assets"
import { useThemeContext } from "src/contexts/Theme"
import { Action, useConfigContext } from "src/contexts"
import cn from "classnames"
import { useIsMobile } from "src/hooks/useIsMobile"
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"
import { PXE } from "@aztec/circuit-types"

export function SideMenuBar({
  isSidebarOpen,
  setIsSidebarOpen,
  setSelectedAsset,
}: {
  isSidebarOpen: boolean
  setIsSidebarOpen: (isSidebarOpen: boolean) => void
  setSelectedAsset: (asset: Asset | undefined) => void
}) {
  const { selectedAction, selectedPage, updateSelectedAction, updateSelectedPage, isAssetAction, pxeURL, pxe } =
    useConfigContext()

  const { isDarkMode } = useThemeContext()
  const { isMobile } = useIsMobile()
  const { showNotes, showGetInfo } = useAdvancedSettingsContext()

  useEffect(() => {
    setIsSidebarOpen(!isMobile)
  }, [isMobile])

  const handleSidebarItemClick = (item: string) => {
    setSelectedAsset(undefined)

    if (isAssetAction(item)) {
      updateSelectedAction(item as Action)
      updateSelectedPage("")
    } else {
      updateSelectedAction(undefined)
      updateSelectedPage(item)
    }

    if (isMobile) {
      setIsSidebarOpen(false)
    }
  }

  console.log("isDarkMode in SideMenuBar: ", isDarkMode)
  console.log("pxeurl in SideMenuBar: ", pxeURL)


  const getButtonClass = (item: string) =>
    `flex items-center w-full px-4 py-2 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 ${
      selectedAction === item || selectedPage === item ? "bg-gray-100 dark:bg-gray-800" : ""
    }`

  return (
    <>
      {isMobile && isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/20 dark:bg-black/40 z-20"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
      <aside
        className={cn(
          "fixed md:static inset-y-0 left-0 z-30 w-64 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700 transition-transform duration-300",
          isSidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex flex-col h-full">
          {/* Sidebar Header */}
          <div className="h-16 flex items-center px-4 border-b border-gray-200 dark:border-gray-700">
            <img
              src={isDarkMode ? obsidionLogoDark : obsidionLogoLight}
              alt="Obsidion Logo"
              className="w-45 h-8 ml-4"
            />
            {isMobile && (
              <button
                onClick={() => setIsSidebarOpen(false)}
                className="ml-auto p-2 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Sidebar Navigation */}
          <nav className="flex-1 p-4 space-y-2">
            <button onClick={() => handleSidebarItemClick("")} className={getButtonClass("")}>
              <Home className="w-5 h-5 mr-3" />
              Home
            </button>
            <button
              onClick={() => handleSidebarItemClick("transactions")}
              className={getButtonClass("transactions")}
            >
              <History className="w-5 h-5 mr-3" />
              Transactions
            </button>
            <button
              onClick={() => handleSidebarItemClick("apps")}
              className={getButtonClass("apps")}
            >
              <LayoutGrid className="w-5 h-5 mr-3" />
              Apps
            </button>
            <button
              onClick={() => handleSidebarItemClick("addressbook")}
              className={getButtonClass("addressbook")}
            >
              <Book className="w-5 h-5 mr-3" />
              Contacts
            </button>
            {showNotes && (
              <button
                onClick={() => handleSidebarItemClick("note_discovery")}
                className={getButtonClass("note_discovery")}
              >
                <Notebook className="w-5 h-5 mr-3" />
                Note Discovery
              </button>
            )}
            {showGetInfo && pxe && (
            <button
              onClick={() => handleSidebarItemClick("getinfo")}
              className={`${getButtonClass("getinfo")} text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300`}
            >
              <Info className="w-5 h-5 mr-3" />
              Get Info
              </button>
            )}
            <button
              onClick={() => handleSidebarItemClick("settings")}
              className={getButtonClass("settings")}
            >
              <Settings className="w-5 h-5 mr-3" />
              Settings
            </button>
          </nav>
        </div>
      </aside>
    </>
  )
}
