import { Moon, Sun, Bell, GlobeIcon, Settings } from "lucide-react"
import { obsidionLogoDark3 } from "src/assets"
import { Menu } from "lucide-react"
import { useNetworkContext, useUIConfigContext } from "src/contexts"
import { useNetworks } from "src/hooks/useNetworks"
import { useEffect, useState } from "react"
import { NetworkConfig } from "src/backend"
import { TransactionQueueManager } from "src/backend/services/TransactionQueueManager"
import { useNavigate } from "react-router-dom"

export function Header({
  isSidebarOpen,
  setIsSidebarOpen,
}: {
  isSidebarOpen: boolean
  setIsSidebarOpen: (isSidebarOpen: boolean) => void
}) {
  const navigate = useNavigate()
  const { selectedNetwork, isSwitchingNetwork, sortedNetworks, handleSwitchNetwork } = useNetworks()
  const { isDarkMode, toggleTheme, updateSelectedPage, updateSelectedSettingPage } =
    useUIConfigContext()
  const { networkStatus } = useNetworkContext()
  const [_selectedNetwork, _setSelectedNetwork] = useState<NetworkConfig | null>(null)
  const [transactionCount, setTransactionCount] = useState(0)
  const [bellFeedback, setBellFeedback] = useState(false)

  // Get transaction queue service
  const transactionQueueService = TransactionQueueManager.getInstance()

  // Update transaction count when the component mounts
  useEffect(() => {
    const updateTransactionCount = () => {
      const queue = transactionQueueService.getQueue()
      setTransactionCount(queue.length)
    }

    // Initial count
    updateTransactionCount()

    // Listen for queue updates
    transactionQueueService.on("queueUpdated", updateTransactionCount)

    return () => {
      transactionQueueService.off("queueUpdated", updateTransactionCount)
    }
  }, [transactionQueueService])

  useEffect(() => {
    if (selectedNetwork) {
      _setSelectedNetwork(selectedNetwork)
    }
  }, [selectedNetwork])

  const handleVisitNetworkSettings = (e: React.MouseEvent<HTMLButtonElement>) => {
    updateSelectedPage("settings")
    updateSelectedSettingPage("networks")
    navigate("/settings")
  }

  const handleBellClick = () => {
    const queue = transactionQueueService.getQueue()

    if (queue.length === 0) {
      // Provide visual feedback when there are no transactions
      setBellFeedback(true)
      setTimeout(() => setBellFeedback(false), 300)
    } else {
      // Restore transaction toast container if it exists
      transactionQueueService.emit("restoreTray")
    }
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
        <button
          onClick={handleBellClick}
          className={`relative p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-all duration-150 ${
            bellFeedback ? "bg-gray-200 dark:bg-gray-700 scale-110" : ""
          }`}
        >
          <Bell className="w-5 h-5" />
          {transactionCount > 0 && (
            <span className="absolute -top-1 -right-1 bg-purple-600 dark:bg-blue-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs">
              {transactionCount}
            </span>
          )}
        </button>

        <div className="group relative">
          <div className="flex items-center gap-2 bg-gray-200 dark:bg-gray-800 rounded-lg px-4 py-2 cursor-pointer hover:bg-gray-300 dark:hover:bg-gray-700">
            <GlobeIcon className="w-4 h-4" color={isDarkMode ? "white" : "black"} />

            <span className="text-sm text-gray-600 dark:text-gray-200">
              {selectedNetwork && selectedNetwork.displayName}
            </span>
            {networkStatus === "stable" && <span className="w-2 h-2 bg-green-400 rounded-full" />}
            {networkStatus === "unstable" && <span className="w-2 h-2 bg-red-400 rounded-full" />}
          </div>

          <div className="absolute text-left right-0 top-full mt-2 w-48 p-4 bg-white dark:bg-gray-800 shadow-lg rounded-md border border-gray-200 dark:border-gray-700 z-10 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200">
            <div className="flex items-center justify-between mb-3 border-b border-gray-200 dark:border-gray-700 pb-2">
              <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                Switch Network
              </h4>
              <div className="relative">
                <button
                  onClick={handleVisitNetworkSettings}
                  className="peer p-1 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-1"
                >
                  <Settings className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="max-h-60 overflow-y-auto">
              {sortedNetworks.map((network) => (
                <div
                  key={network.name}
                  className={`flex items-center justify-between p-2 rounded-md cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 mb-1 ${
                    _selectedNetwork?.name === network.name ? "bg-gray-100 dark:bg-gray-700" : ""
                  }`}
                  onClick={() => _setSelectedNetwork(network)}
                >
                  <span className="text-sm text-center text-gray-700 dark:text-gray-300">
                    {"・ " + network.displayName}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => {
                  if (_selectedNetwork) {
                    handleSwitchNetwork(_selectedNetwork)
                  }
                }}
                disabled={_selectedNetwork?.current}
                className="w-full py-2 text-sm text-center text-white bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSwitchingNetwork ? "Switching Network..." : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
  )
}
