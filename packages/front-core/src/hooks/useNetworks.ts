import { useEffect, useState } from "react"
import { NetworkConfig, NetworkStorage, resetStorageForNetwork } from "src/backend"
import { useAztecContext } from "src/contexts"

export const useNetworks = () => {
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)

  const { networks, setNetworks, currentNetwork, setCurrentNetwork } = useAztecContext()
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false)

  useEffect(() => {
    const initNetworkId = async () => {
      // If no id, get it from the node
      if (currentNetwork && currentNetwork.id === "") {
        const newNetworkId = await NetworkStorage.get().getNetworkId(currentNetwork.nodeUrl)
        await NetworkStorage.get().updateNetwork(currentNetwork.name, {
          ...currentNetwork,
          id: newNetworkId,
        })
      }
    }
    initNetworkId()
  }, [currentNetwork])

  // Sort networks to show current network at the top
  const sortedNetworks = [...networks].sort((a, b) => {
    if (a.current) return -1
    if (b.current) return 1
    return 0
  })

  const handleSwitchNetwork = async (selectedNetwork: NetworkConfig): Promise<boolean> => {
    if (!selectedNetwork) return false
    setIsSwitchingNetwork(true)
    // Update networks array to mark the selected network as current
    const updatedNetworks = networks.map((network) => ({
      ...network,
      current: network.name === selectedNetwork.name,
    }))

    setNetworks(updatedNetworks)

    try {
      // Save the updated networks to storage
      await NetworkStorage.get().switchNetwork(selectedNetwork.name)
      setIsSwitchingNetwork(false)

      return true
    } catch (err) {
      console.error("Failed to switch network:", err)
      setIsSwitchingNetwork(false)
      return false
    }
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

    setNetworks(networks.filter((n) => n.name !== networkToRemove.name))
    await resetStorageForNetwork(networkToRemove.name)
    await NetworkStorage.get().removeNetworkConfig(networkToRemove.name)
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

  const handleResetNetwork = async (): Promise<boolean> => {
    if (!currentNetwork) return false

    // Check if the network ID has changed and update accordingly
    try {
      await resetStorageForNetwork(currentNetwork.name)

      const storedNetwork = await NetworkStorage.get().getNetwork()
      const newNetworkId = await NetworkStorage.get().getNetworkId(storedNetwork.nodeUrl)

      if (storedNetwork.id !== newNetworkId) {
        // Update the network with the new ID
        const updatedNetwork = { ...storedNetwork, id: newNetworkId }
        await NetworkStorage.get().updateNetwork(storedNetwork.name, updatedNetwork)
      }

      return true
    } catch (error) {
      console.error("Failed to reset network:", error)
      return false
    }
  }

  return {
    networks,
    currentNetwork,
    isSwitchingNetwork,
    isAddModalOpen,
    isEditModalOpen,
    editingNetwork,
    sortedNetworks,
    setCurrentNetwork,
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
