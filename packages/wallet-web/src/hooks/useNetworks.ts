import { useEffect } from "react"
import { useState } from "react"
import { NetworkConfig, synchNetwork } from "src/backend"
import { NetworkStorage, resetStorageForNetwork } from "src/backend"

export const useNetworks = () => {
  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)
  const [selectedNetwork, setSelectedNetwork] = useState<NetworkConfig | null>(
    networks.find((n) => n.current) || null,
  )
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false)

  // Load networks from storage on initial load
  useEffect(() => {
    const loadNetworks = async () => {
      const storedNetworks = await NetworkStorage.getAllNetworkConfigs()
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
      await NetworkStorage.addNetwork(network)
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

        const currentNetwork = await NetworkStorage.getNetwork()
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
