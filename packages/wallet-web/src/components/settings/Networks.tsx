import { Edit, ListRestart, Loader2, Plus, Trash2 } from "lucide-react"
import { NetworkModal } from "../modals"
import { useNetworks, NetworkConfig } from "@obsidion/front-core"
import { useEffect, useState } from "react"

export function Networks() {
  const {
    networks,
    isEditModalOpen,
    editingNetwork,
    selectedNetwork,
    isSwitchingNetwork,
    sortedNetworks,
    setIsEditModalOpen,
    setEditingNetwork,
    handleSwitchNetwork,
    handleRemoveNetwork,
    handleEditNetwork,
    handleResetNetwork,
  } = useNetworks()
  const [_selectedNetwork, _setSelectedNetwork] = useState<NetworkConfig | null>(null)

  useEffect(() => {
    if (selectedNetwork) {
      _setSelectedNetwork(selectedNetwork)
    }
  }, [selectedNetwork])

  return (
    <>
      <div className="space-y-8 max-w-full px-4 mb-6">
        <div>
          <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
            Network Configurations
          </h2>
          {/* <p className="text-gray-600 dark:text-gray-400 mb-8">
            You can switch between different networks here and add custom networks.
          </p> */}

          <p className="text-gray-600 dark:text-gray-400 mb-8">
            You can switch between different networks here.
          </p>
          <div className="space-y-4">
            {sortedNetworks.map((network) => (
              <label
                key={network.name}
                className={`flex cursor-pointer items-center justify-between p-4 border rounded-lg ${
                  _selectedNetwork?.name === network.name
                    ? "border-purple-300 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
                    : "hover:bg-gray-50 dark:hover:bg-gray-700/50"
                }`}
              >
                <div className="flex items-center space-x-3 w-full">
                  <input
                    type="radio"
                    checked={_selectedNetwork?.name === network.name}
                    onChange={() => _setSelectedNetwork(network)}
                    className="mr-2 h-5 w-5 text-purple-600 dark:text-blue-400"
                  />
                  <div className="space-y-1 w-full">
                    <div className="flex justify-between w-full">
                      <div className="flex items-center gap-2">
                        <h3 className="text-md">{network.displayName}</h3>
                        {network.current && (
                          <span className="px-2 py-1 text-xs bg-purple-50 text-purple-800 dark:bg-blue-100 dark:text-blue-800 rounded-full">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="flex items-center">
                        {network.current && _selectedNetwork && (
                          <div className="group relative">
                            <button
                              type="button"
                              className="p-2 text-gray-400 hover:text-yellow-500 dark:text-gray-500 dark:hover:text-yellow-400 rounded-md hover:bg-yellow-50 dark:hover:bg-yellow-900/20 transition-colors mr-2"
                              onClick={async () => {
                                const message = `Are you sure you want to reset all data for Sandbox? This will clear all accounts, balances, tokens, and contacts for this network.`

                                if (window.confirm(message)) {
                                  const success = await handleResetNetwork()
                                  if (success) {
                                    window.location.reload()
                                  }
                                }
                              }}
                              aria-label="Reset network"
                            >
                              <ListRestart className="w-4 h-4" />
                            </button>
                            <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                              Reset Network
                            </span>
                          </div>
                        )}
                        {networks.length !== 1 && !network.current && (
                          <div className="group relative">
                            <button
                              className="p-2 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 rounded-md hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors mr-2"
                              onClick={async (e) => {
                                e.preventDefault()
                                const message = `Are you sure you want to remove the ${network.displayName} network?`

                                if (window.confirm(message)) {
                                  await handleRemoveNetwork(network)
                                }
                              }}
                              aria-label="Remove network"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                            <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                              Remove Network
                            </span>
                          </div>
                        )}
                        <div className="group relative">
                          <button
                            className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                            onClick={(e) => {
                              e.preventDefault()
                              setEditingNetwork(network)
                              setIsEditModalOpen(true)
                            }}
                          >
                            <Edit className="h-4 w-4" />
                          </button>
                          <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                            Edit Network
                          </span>
                        </div>
                      </div>
                    </div>
                    <p className="text-sm text-gray-500">Type: {network.type}</p>
                    <p className="text-sm text-gray-500">Description: {network.description}</p>
                    {_selectedNetwork?.name === network.name && (
                      <>
                        {network.pxeUrl && (
                          <p className="text-sm text-gray-500">PXE URL: {network.pxeUrl}</p>
                        )}
                        <p className="text-sm text-gray-500">Node URL: {network.nodeUrl}</p>
                        <p className="text-sm text-gray-500">L1 RPC URL: {network.l1RpcUrl}</p>
                      </>
                    )}
                  </div>
                </div>
              </label>
            ))}

            {/* <button
              className="flex items-center justify-center w-full py-2 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800"
              onClick={() => setIsAddModalOpen(true)}
            >
              <Plus className="h-4 w-4 mr-2" />
              Add Custom Network
            </button> */}
          </div>
        </div>

        {_selectedNetwork && (
          <div className="flex justify-end">
            {isSwitchingNetwork ? (
              <Loader2 className="w-5 h-5 mt-2 mr-12 animate-spin" />
            ) : (
              <button
                type="button"
                disabled={_selectedNetwork.current}
                onClick={async () => {
                  await handleSwitchNetwork(_selectedNetwork)
                  window.location.reload()
                }}
                className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Switch Network
              </button>
            )}
          </div>
        )}
      </div>

      {/* Add Network Modal */}
      {/* <NetworkModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSubmit={handleAddNetwork}
      /> */}

      {/* Edit Network Modal */}
      <NetworkModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false)
          setEditingNetwork(null)
        }}
        network={editingNetwork}
        onSubmit={handleEditNetwork}
      />
    </>
  )
}
