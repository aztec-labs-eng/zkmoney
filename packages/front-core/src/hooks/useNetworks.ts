import { useEffect, useState } from "react"
import { NetworkConfig, NetworkStorage, resetStorageForNetwork } from "src/backend"
import { useNetworkContext } from "src/contexts"

export const useNetworks = () => {
  const {
    currentNetwork: selectedNetwork,
    setCurrentNetwork: setSelectedNetwork,
    networks,
    setNetworks,
  } = useNetworkContext()
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false)

  useEffect(() => {
    const initNetworkId = async () => {
      // If no id, get it from the node
      if (selectedNetwork && selectedNetwork.id === "") {
        const newNetworkId = await NetworkStorage.get().getNetworkId(selectedNetwork.nodeUrl)
        await NetworkStorage.get().updateNetwork(selectedNetwork.name, {
          ...selectedNetwork,
          id: newNetworkId,
        })
      }
    }
    initNetworkId()
  }, [selectedNetwork])

  // Sort networks to show current network at the top
  const sortedNetworks = [...networks].sort((a, b) => {
    if (a.current) return -1
    if (b.current) return 1
    return 0
  })

  const handleSwitchNetwork = async (selectedNetwork: NetworkConfig) => {
    if (!selectedNetwork) return
    setIsSwitchingNetwork(true)
    // Update networks array to mark the selected network as current
    const updatedNetworks = networks.map((network) => ({
      ...network,
      current: network.name === selectedNetwork.name,
    }))

    setNetworks(updatedNetworks)

    // Save the updated networks to storage
    await NetworkStorage.get().switchNetwork(selectedNetwork.name)
    setIsSwitchingNetwork(false)
    window.location.reload()
  }

  const handleAddNetwork = async (network: NetworkConfig) => {
    try {
      await NetworkStorage.get().addNetwork(network)
      const newNetworks = [...networks, network]
      setNetworks(newNetworks)
      setIsAddModalOpen(false)
    } catch (err) {
      throw err
    }
  }

  const handleRemoveNetwork = async (networkToRemove: NetworkConfig) => {
    if (networks.length <= 1) return
    if (networkToRemove.current) return

    if (window.confirm(`Are you sure you want to remove ${networkToRemove.displayName}?`)) {
      setNetworks(networks.filter((n) => n.name !== networkToRemove.name))
      await resetStorageForNetwork(networkToRemove.name)
      await NetworkStorage.get().removeNetworkConfig(networkToRemove.name)
    }
  }

  const handleEditNetwork = async (network: NetworkConfig) => {
    // Update the network in storage
    if (!editingNetwork) return
    try {
      await NetworkStorage.get().updateNetwork(editingNetwork.name, network)
      const updatedNetworks = networks.map((n) => (n.name === editingNetwork?.name ? network : n))
      setNetworks(updatedNetworks)
      setIsEditModalOpen(false)
      setEditingNetwork(null)
    } catch (err) {
      throw err
    }
  }

  const handleResetNetwork = async (sandboxRestart: boolean = false) => {
    if (!selectedNetwork) return

    const message = sandboxRestart
      ? `It seems that you restarted sandbox "${selectedNetwork.displayName}". Reset all data, e.g. accounts, contracts, tokens, etc?`
      : `Are you sure you want to reset all data for ${selectedNetwork.displayName}? This will clear all accounts, balances, tokens, and contacts for this network.`

    if (window.confirm(message)) {
      // Check if the network ID has changed and update accordingly
      try {
        await resetStorageForNetwork(selectedNetwork.name)

        const currentNetwork = await NetworkStorage.get().getNetworkSync()
        const newNetworkId = await NetworkStorage.get().getNetworkId(currentNetwork.nodeUrl)

        if (currentNetwork.id !== newNetworkId) {
          // Update the network with the new ID
          const updatedNetwork = { ...currentNetwork, id: newNetworkId }
          await NetworkStorage.get().updateNetwork(currentNetwork.name, updatedNetwork)
        }

        window.location.reload()
      } catch (error) {
        console.error("Failed to reset network:", error)
      }
      // Reload the page to ensure all state is refreshed
    } else {
      console.log("handleResetNetwork: User cancelled")
    }
  }

  return {
    networks,
    selectedNetwork,
    isSwitchingNetwork,
    isAddModalOpen,
    isEditModalOpen,
    editingNetwork,
    sortedNetworks,
    setSelectedNetwork,
    setIsAddModalOpen,
    setIsEditModalOpen,
    setEditingNetwork,
    handleSwitchNetwork,
    handleAddNetwork,
    handleRemoveNetwork,
    handleEditNetwork,
    handleResetNetwork,
  }
}
