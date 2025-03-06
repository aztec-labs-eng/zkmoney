import { Moon, Sun, Bell, NetworkIcon, GlobeIcon } from "lucide-react"
import { obsidionLogoDark3 } from "src/assets"
import { Menu } from "lucide-react"
import { useNetworkContext, useUIConfigContext } from "src/contexts"
import { useEffect, useState } from "react"
import { NetworkStorage } from "src/backend/services/storages/NetworkStorage"

export function Header({
  isSidebarOpen,
  setIsSidebarOpen,
}: {
  isSidebarOpen: boolean
  setIsSidebarOpen: (isSidebarOpen: boolean) => void
}) {
  const [network, setNetwork] = useState<string | null>(null)
  const { isDarkMode, toggleTheme, updateSelectedPage, updateSelectedSettingPage } =
    useUIConfigContext()
  const { networkStatus } = useNetworkContext()

  useEffect(() => {
    const currentNetwork = NetworkStorage.getNetwork().type
    setNetwork(currentNetwork.charAt(0).toUpperCase() + currentNetwork.slice(1))
  }, [])

  const handleVisitNetworkSettings = () => {
    updateSelectedPage("settings")
    updateSelectedSettingPage("networks")
  }

  return (
    <header className="h-16 py-4 flex items-center justify-between px-4 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
      <div className="flex items-center">
        <button
          onClick={() => setIsSidebarOpen(!isSidebarOpen)}
          className="md:hidden p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 mr-2"
        >
          <Menu className="w-6 h-6" />
        </button>
        <img src={obsidionLogoDark3} alt="Obsidion Logo" className="md:hidden w-6 h-6" />
      </div>
      <div className="flex items-center gap-4 mr-4">
        <button
          onClick={() => toggleTheme()}
          className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
        >
          {isDarkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
        </button>
        <button className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700">
          <Bell className="w-5 h-5" />
        </button>
        <button
          className="flex items-center gap-2 bg-gray-200 dark:bg-gray-800 rounded-lg px-4 py-2 cursor-pointer hover:bg-gray-300 dark:hover:bg-gray-700"
          onClick={handleVisitNetworkSettings}
        >
          <GlobeIcon className="w-4 h-4" color={isDarkMode ? "white" : "black"} />
          <span className="text-sm text-gray-600 dark:text-gray-200">{network}</span>
          {networkStatus === "stable" && <span className="w-2 h-2 bg-green-400 rounded-full" />}
          {networkStatus === "unstable" && <span className="w-2 h-2 bg-red-400 rounded-full" />}
        </button>
      </div>
    </header>
  )
}
