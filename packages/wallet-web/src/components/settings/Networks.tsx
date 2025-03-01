import { useState, useEffect } from "react"
import { Edit, Plus, Trash2 } from "lucide-react"
import { NetworkConfig, NetworkStorage } from "src/backend"

export function Networks() {
  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)
  const [selectedNetwork, setSelectedNetwork] = useState<NetworkConfig | null>(
    networks.find((n) => n.current) || null,
  )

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

  const handleSwitchNetwork = () => {
    if (!selectedNetwork) return

    // Update networks array to mark the selected network as current
    const updatedNetworks = networks.map((network) => ({
      ...network,
      current: network.name === selectedNetwork.name,
    }))

    setNetworks(updatedNetworks)

    // Save the updated networks to storage
    NetworkStorage.switchNetwork(selectedNetwork.name)
    window.location.reload()
  }

  const handleRemoveNetwork = (networkToRemove: NetworkConfig) => {
    if (networks.length <= 2) return
    if (networkToRemove.current) return

    if (window.confirm(`Are you sure you want to remove ${networkToRemove.name}?`)) {
      setNetworks(networks.filter((n) => n.name !== networkToRemove.name))
      NetworkStorage.removeNetworkConfig(networkToRemove.name)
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
                      <h3 className="text-md">{network.name}</h3>
                      {network.current && (
                        <span className="px-2 py-1 text-xs bg-purple-50 text-purple-800 dark:bg-blue-100 dark:text-blue-800 rounded-full">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="flex items-center">
                      {networks.length !== 1 && !network.current && (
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
                      )}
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
          <button
            type="button"
            disabled={selectedNetwork.current}
            onClick={handleSwitchNetwork}
            className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Switch Network
          </button>
        </div>
      )}

      {/* Add Network Modal */}
      <NetworkModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSubmit={(network) => {
          try {
            NetworkStorage.addNetwork(network)
            const newNetworks = [...networks, network]
            setNetworks(newNetworks)
            setIsAddModalOpen(false)
          } catch (err) {
            throw err
          }
        }}
      />

      {/* Edit Network Modal */}
      <NetworkModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false)
          setEditingNetwork(null)
        }}
        network={editingNetwork}
        onSubmit={(network) => {
          const updatedNetworks = networks.map((n) =>
            n.name === editingNetwork?.name ? network : n,
          )
          setNetworks(updatedNetworks)
          setIsEditModalOpen(false)
          setEditingNetwork(null)

          // Update the network in storage
          if (editingNetwork) {
            NetworkStorage.updateNetwork(editingNetwork.name, network)
          }
        }}
      />
    </div>
  )
}

interface NetworkModalProps {
  isOpen: boolean
  onClose: () => void
  onSubmit: (network: NetworkConfig) => void
  network?: NetworkConfig | null
}

function NetworkModal({ isOpen, onClose, onSubmit, network }: NetworkModalProps) {
  const [formData, setFormData] = useState<NetworkConfig>({
    name: network?.name || "",
    type: network?.type || "devnet",
    pxeUrl: network?.pxeUrl || "",
    nodeUrl: network?.nodeUrl || "",
    l1RpcUrl: network?.l1RpcUrl || "",
  })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (network) {
      setFormData({
        name: network.name,
        type: network.type,
        pxeUrl: network.pxeUrl,
        nodeUrl: network.nodeUrl,
        l1RpcUrl: network.l1RpcUrl,
      })
    }
    setError(null)
  }, [network])

  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false)
  const [isPXEInputFocused, setIsPXEInputFocused] = useState(false)
  const [isNodeInputFocused, setIsNodeInputFocused] = useState(false)
  const [isL1RPCInputFocused, setIsL1RPCInputFocused] = useState(false)

  const getPXEUrlSuggestions = () => {
    if (formData.type === "sandbox") {
      return ["http://localhost:8080"]
    } else {
      return ["http://localhost:8080", "https://pxe.obsidion.xyz"]
    }
  }

  const getNodeUrlSuggestions = () => {
    if (formData.type === "sandbox") {
      return ["http://localhost:8080"]
    } else {
      return ["http://localhost:8080", "https://pxe.obsidion.xyz"]
    }
  }

  const getL1RpcUrlSuggestions = () => {
    if (formData.type === "sandbox") {
      return ["http://localhost:8545"]
    } else {
      return ["http://localhost:8545", "https://pxe.obsidion.xyz"]
    }
  }

  const handleSubmit = () => {
    // Check for empty required fields
    if (!formData.name || !formData.pxeUrl || !formData.nodeUrl || !formData.l1RpcUrl) {
      setError("All fields are required")
      return
    }

    // Validate network type
    if (formData.type === "testnet" || formData.type === "mainnet") {
      setError(`Network type "${formData.type}" is not supported yet.`)
      return
    }

    // Check if pxe.obsidion.xyz is being used with sandbox network type
    if (
      formData.type === "sandbox" &&
      (formData.pxeUrl.includes("pxe.obsidion.xyz") ||
        formData.nodeUrl.includes("pxe.obsidion.xyz") ||
        formData.l1RpcUrl.includes("pxe.obsidion.xyz"))
    ) {
      setError("pxe.obsidion.xyz is not supported for sandbox")
      return
    }

    // Clear any previous errors
    setError(null)
    try {
      onSubmit(formData)
    } catch (err) {
      // If onSubmit throws an error, catch it and display it
      setError(err instanceof Error ? err.message : "An error occurred")
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-800 rounded-lg max-w-md w-full p-6 shadow-lg">
        <div className="mb-4">
          <h2 className="text-xl font-semibold">
            {network ? "Edit Network" : "Add Custom Network"}
          </h2>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-sm font-medium">Network Name</label>
            <input
              type="text"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Network Type</label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setTypeDropdownOpen(!typeDropdownOpen)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200 flex justify-between items-center"
              >
                <span>{formData.type}</span>
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              {typeDropdownOpen && (
                <div className="absolute z-10 mt-1 w-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg">
                  {["sandbox", "devnet", "testnet", "mainnet"].map((type) => (
                    <button
                      key={type}
                      className="block w-full text-left px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700"
                      onClick={() => {
                        setFormData({ ...formData, type: type as NetworkConfig["type"] })
                        setTypeDropdownOpen(false)
                      }}
                    >
                      {type}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">PXE URL</label>
            <div className="relative">
              <input
                type="text"
                value={formData.pxeUrl}
                onChange={(e) => setFormData({ ...formData, pxeUrl: e.target.value })}
                onFocus={() => setIsPXEInputFocused(true)}
                onBlur={() => setTimeout(() => setIsPXEInputFocused(false), 200)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter PXE URL"
              />
              {isPXEInputFocused && (
                <div className="absolute left-0 right-0 top-[calc(100%+8px)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
                  {getPXEUrlSuggestions()
                    .filter((suggestion) => suggestion !== formData.pxeUrl)
                    .map((suggestion, index) => (
                      <div
                        key={index}
                        className="px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                        onClick={() => setFormData({ ...formData, pxeUrl: suggestion })}
                      >
                        {suggestion}
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Node URL</label>
            <div className="relative">
              <input
                type="text"
                value={formData.nodeUrl}
                onChange={(e) => setFormData({ ...formData, nodeUrl: e.target.value })}
                onFocus={() => setIsNodeInputFocused(true)}
                onBlur={() => setTimeout(() => setIsNodeInputFocused(false), 200)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter Node URL"
              />
              {isNodeInputFocused && (
                <div className="absolute left-0 right-0 top-[calc(100%+8px)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
                  {getNodeUrlSuggestions()
                    .filter((suggestion) => suggestion !== formData.nodeUrl)
                    .map((suggestion, index) => (
                      <div
                        key={index}
                        className="px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                        onClick={() => setFormData({ ...formData, nodeUrl: suggestion })}
                      >
                        {suggestion}
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">L1 RPC URL</label>
            <div className="relative">
              <input
                type="text"
                value={formData.l1RpcUrl}
                onChange={(e) => setFormData({ ...formData, l1RpcUrl: e.target.value })}
                onFocus={() => setIsL1RPCInputFocused(true)}
                onBlur={() => setTimeout(() => setIsL1RPCInputFocused(false), 200)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter L1 RPC URL"
              />
              {isL1RPCInputFocused && (
                <div className="absolute left-0 right-0 top-[calc(100%+8px)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
                  {getL1RpcUrlSuggestions()
                    .filter((suggestion) => suggestion !== formData.l1RpcUrl)
                    .map((suggestion, index) => (
                      <div
                        key={index}
                        className="px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                        onClick={() => setFormData({ ...formData, l1RpcUrl: suggestion })}
                      >
                        {suggestion}
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              className="px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors"
              onClick={handleSubmit}
            >
              {network ? "Save Changes" : "Add Network"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
