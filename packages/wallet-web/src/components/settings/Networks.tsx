import { useState, useEffect } from "react"
import { Edit, ListRestart, Loader2, Plus, Trash2 } from "lucide-react"
import { AddressStorage, NetworkConfig, NetworkStorage } from "src/backend"
import { NetworkModal } from "../modals"
import { resetStorageForNetwork, synchNetwork } from "src/backend/services/storages/utils"

export function Networks() {
  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)
  const [selectedNetwork, setSelectedNetwork] = useState<NetworkConfig | null>(
    networks.find((n) => n.current) || null,
  )
  const [isAddingNetwork, setIsAddingNetwork] = useState(false)
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false)

  // Load networks from storage on initial load
  useEffect(() => {
    const loadNetworks = async () => {
      const storedNetworks = NetworkStorage.getAllNetworkConfigs()
      setNetworks(Object.values(storedNetworks))

      const current = Object.values(storedNetworks).find((n) => n.current)
      if (current) {
        setSelectedNetwork(current)
      }
    }

    loadNetworks()
  }, [])

  // Find current network on initial load
  useEffect(() => {
    const current = networks.find((n) => n.current)
    if (current) {
      setSelectedNetwork(current)
    }
  }, [])

  // Sort networks to show current network at the top
  const sortedNetworks = [...networks].sort((a, b) => {
    if (a.current) return -1
    if (b.current) return 1
    return 0
  })

  const handleSwitchNetwork = async () => {
    if (!selectedNetwork) return
    setIsSwitchingNetwork(true)
    // Update networks array to mark the selected network as current
    const updatedNetworks = networks.map((network) => ({
      ...network,
      current: network.name === selectedNetwork.name,
    }))

    setNetworks(updatedNetworks)

    // check if
    // 1. network's address storage is empty
    // 2. there is an existing network with the same id
    const existingNetworkWithSameId = networks.find(
      (network) => network.id === selectedNetwork.id && network.name !== selectedNetwork.name,
    )
    console.log("existingNetworkWithSameId", existingNetworkWithSameId)

    if (existingNetworkWithSameId) {
      await synchNetwork(existingNetworkWithSameId, selectedNetwork)
    }

    // Save the updated networks to storage
    await NetworkStorage.switchNetwork(selectedNetwork.name)
    setIsSwitchingNetwork(false)
    window.location.reload()
  }

  const handleAddNetwork = async (network: NetworkConfig) => {
    try {
      setIsAddingNetwork(true)
      NetworkStorage.addNetwork(network)
      const newNetworks = [...networks, network]
      setNetworks(newNetworks)
      setIsAddModalOpen(false)
      setIsAddingNetwork(false)
    } catch (err) {
      throw err
    }
  }

  const handleRemoveNetwork = async (networkToRemove: NetworkConfig) => {
    if (networks.length <= 2) return
    if (networkToRemove.current) return

    if (window.confirm(`Are you sure you want to remove ${networkToRemove.name}?`)) {
      setNetworks(networks.filter((n) => n.name !== networkToRemove.name))
      NetworkStorage.removeNetworkConfig(networkToRemove.name)
      await resetStorageForNetwork(networkToRemove.name)
    }
  }

  const handleEditNetwork = async (network: NetworkConfig) => {
    // Update the network in storage
    if (!editingNetwork) return
    try {
      await NetworkStorage.updateNetwork(editingNetwork.name, network)
      const updatedNetworks = networks.map((n) => (n.name === editingNetwork?.name ? network : n))
      setNetworks(updatedNetworks)
      setIsEditModalOpen(false)
      setEditingNetwork(null)
    } catch (err) {
      throw err
    }
  }

  const handleResetNetwork = async () => {
    if (!selectedNetwork) return
    if (
      window.confirm(
        `Are you sure you want to reset all data for ${selectedNetwork.displayName}? This will clear all accounts, balances, tokens, and contacts for this network.`,
      )
    ) {
      // Check if the network ID has changed and update accordingly
      try {
        await resetStorageForNetwork(selectedNetwork.name)

        const currentNetwork = NetworkStorage.getNetwork()
        const newNetworkId = await NetworkStorage.getNetworkId(currentNetwork.pxeUrl)

        if (currentNetwork.id !== newNetworkId) {
          // Update the network with the new ID
          const updatedNetwork = { ...currentNetwork, id: newNetworkId }
          await NetworkStorage.updateNetwork(currentNetwork.name, updatedNetwork)
        }
      } catch (error) {
        console.error("Failed to check network ID:", error)
      }
      // Reload the page to ensure all state is refreshed
      window.location.reload()
    }
  }

  return (
    <div className="space-y-8 max-w-full px-4 mb-6">
      <div>
        <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
          Network Configurations
        </h2>
        <p className="text-gray-600 dark:text-gray-400 mb-8">
          You can switch between different networks here and add custom networks.
        </p>

        <div className="space-y-4">
          {sortedNetworks.map((network) => (
            <label
              key={network.name}
              className={`flex cursor-pointer items-center justify-between p-4 border rounded-lg ${
                selectedNetwork?.name === network.name
                  ? "border-purple-300 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
                  : "hover:bg-gray-50 dark:hover:bg-gray-700/50"
              }`}
            >
              <div className="flex items-center space-x-3 w-full">
                <input
                  type="radio"
                  checked={selectedNetwork?.name === network.name}
                  onChange={() => setSelectedNetwork(network)}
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
                      {network.current && selectedNetwork && (
                        <div className="group relative">
                          <button
                            type="button"
                            className="p-2 text-gray-400 hover:text-yellow-500 dark:text-gray-500 dark:hover:text-yellow-400 rounded-md hover:bg-yellow-50 dark:hover:bg-yellow-900/20 transition-colors mr-2"
                            onClick={handleResetNetwork}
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
                            onClick={(e) => {
                              e.preventDefault()
                              handleRemoveNetwork(network)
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

                  {selectedNetwork?.name === network.name && (
                    <>
                      <p className="text-sm text-gray-500">PXE URL: {network.pxeUrl}</p>
                      <p className="text-sm text-gray-500">Node URL: {network.nodeUrl}</p>
                      <p className="text-sm text-gray-500">L1 RPC URL: {network.l1RpcUrl}</p>
                    </>
                  )}
                </div>
              </div>
            </label>
          ))}

          <button
            className="flex items-center justify-center w-full py-2 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800"
            onClick={() => setIsAddModalOpen(true)}
          >
            <Plus className="h-4 w-4 mr-2" />
            Add Custom Network
          </button>
        </div>
      </div>

      {selectedNetwork && (
        <div className="flex justify-end">
          {isSwitchingNetwork ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <button
              type="button"
              disabled={selectedNetwork.current}
              onClick={handleSwitchNetwork}
              className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Switch Network
            </button>
          )}
        </div>
      )}

      {/* Add Network Modal */}
      <NetworkModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSubmit={handleAddNetwork}
      />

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
    </div>
  )
}
