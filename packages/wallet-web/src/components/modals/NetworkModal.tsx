import { useEffect, useState } from "react"
import {
  DEFAULT_TESTNET_L1_RPC_URL,
  DEFAULT_TESTNET_PXE_URL,
  NETWORK,
  NetworkConfig,
  NetworkStorage,
} from "src/backend"

interface NetworkModalProps {
  isOpen: boolean
  onClose: () => void
  onSubmit: (network: NetworkConfig) => Promise<void>
  network?: NetworkConfig | null
}

export function NetworkModal({ isOpen, onClose, onSubmit, network }: NetworkModalProps) {
  const [formData, setFormData] = useState<NetworkConfig>({
    name: network?.name || "",
    displayName: network?.displayName || "",
    id: network?.id || "",
    type: network?.type || "testnet",
    description: network?.description || "",
    pxeUrl: network?.pxeUrl || "",
    nodeUrl: network?.nodeUrl || "",
    l1RpcUrl: network?.l1RpcUrl || "",
    fetchContracts: network?.fetchContracts || false,
  })
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (network) {
      setFormData({
        name: network.name,
        displayName: network.displayName,
        id: network.id,
        description: network.description,
        type: network.type,
        pxeUrl: network.pxeUrl,
        nodeUrl: network.nodeUrl,
        l1RpcUrl: network.l1RpcUrl,
        fetchContracts: network.fetchContracts,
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
      return ["http://localhost:8080", DEFAULT_TESTNET_PXE_URL]
    }
  }

  const getNodeUrlSuggestions = () => {
    if (formData.type === "sandbox") {
      return ["http://localhost:8080"]
    } else {
      return ["http://localhost:8080", DEFAULT_TESTNET_PXE_URL]
    }
  }

  const getL1RpcUrlSuggestions = () => {
    if (formData.type === "sandbox") {
      return ["http://localhost:8545"]
    } else {
      return ["http://localhost:8545", DEFAULT_TESTNET_L1_RPC_URL]
    }
  }

  const handleSubmit = async () => {
    // Check for empty required fields
    if (!formData.displayName || !formData.nodeUrl || !formData.l1RpcUrl) {
      setError("All fields are required")
      return
    }

    if (!network) {
      formData.name = formData.displayName.toLowerCase().replace(/ /g, "_")
    }

    // Validate network type
    if (formData.type === NETWORK.MAINNET) {
      setError(`Network type "${formData.type}" is not supported yet.`)
      return
    }

    // Check if pxe.obsidion.xyz is being used with sandbox network type
    if (
      formData.type === NETWORK.TESTNET &&
      (formData.pxeUrl.includes("pxe.obsidion.xyz/sandbox") ||
        formData.nodeUrl.includes("pxe.obsidion.xyz/sandbox") ||
        formData.l1RpcUrl.includes("pxe.obsidion.xyz/sandbox-l1"))
    ) {
      setError("pxe.obsidion.xyz is not supported for sandbox")
      return
    }

    // Clear any previous errors
    setError(null)
    setIsSubmitting(true)

    try {
      if (!formData.id) {
        try {
          const id = await NetworkStorage.getNetworkId(formData.nodeUrl)
          formData.id = id
        } catch (err) {
          setError("Failed to connect to PXE URL. Please check the URL and try again.")
          setIsSubmitting(false)
          return
        }
      }

      await onSubmit(formData)
    } catch (err) {
      // If onSubmit throws an error, catch it and display it
      setError(err instanceof Error ? err.message : "An error occurred")
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center"
      style={{
        zIndex: 9999, // Very high z-index to overcome any other elements
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
      }}
    >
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
              value={formData.displayName}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  displayName: e.target.value,
                })
              }
              className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Network Type</label>
            <div className="relative">
              <button
                type="button"
                onClick={() => (network ? null : setTypeDropdownOpen(!typeDropdownOpen))}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200 flex justify-between items-center"
                disabled={!!network}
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
              {network && (
                <div className="text-xs text-gray-500 mt-1">
                  Network type cannot be changed after creation
                </div>
              )}

              {typeDropdownOpen && (
                <div className="absolute z-10 mt-1 w-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg">
                  {["sandbox", "testnet", "mainnet"].map((type) => (
                    <button
                      key={type}
                      className="block w-full text-left px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700"
                      onClick={() => {
                        setFormData({
                          ...formData,
                          type: type as NetworkConfig["type"],
                        })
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
                disabled={!!network}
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
              {network && (
                <div className="text-xs text-gray-500 mt-1">
                  Node URL cannot be changed after creation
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
                disabled={!!network}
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
              {network && (
                <div className="text-xs text-gray-500 mt-1">
                  L1 RPC URL cannot be changed after creation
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
              disabled={isSubmitting}
            >
              {network ? "Save Changes" : "Add Network"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
