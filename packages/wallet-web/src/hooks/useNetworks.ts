import { useEffect, useState } from "react"
import { NetworkConfig, synchNetwork, NetworkStorage, resetStorageForNetwork } from "src/backend"
import { useNetworkContext } from "src/contexts"

export const useNetworks = () => {
  const {
    pxe,
    currentNetwork: selectedNetwork,
    setCurrentNetwork: setSelectedNetwork,
    networks,
    setNetworks,
  } = useNetworkContext()
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [editingNetwork, setEditingNetwork] = useState<NetworkConfig | null>(null)
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false)

  // TODO: Temp disable this,
  // because this gets triggered when you switch to the "same" but different instnace of network.
  // useEffect(() => {
  //   const initNetworkId = async () => {
  //     if (!pxe) return
  //     const network = NetworkStorage.getNetworkSync()
  //     // only apply to sandbox network
  //     if (
  //       network.type !== "sandbox" &&
  //       network.name === "sandbox_(remote_pxe)" &&
  //       network.id !== ""
  //     )
  //       return
  //     const firstBlock = await pxe.getBlock(1)
  //     if (!firstBlock) {
  //       throw new Error("Failed to get first block")
  //     }

  //     const firstBlockHash = await firstBlock.hash()

  //     if (network.id !== firstBlockHash.toString()) {
  //       await handleResetNetwork(true)
  //     }
  //   }
  //   initNetworkId()
  // }, [pxe, selectedNetwork])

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
      await resetStorageForNetwork(networkToRemove.name)
      await NetworkStorage.removeNetworkConfig(networkToRemove.name)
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

  const handleResetNetwork = async (sandboxRestart: boolean = false) => {
    if (!selectedNetwork) return

    const message = sandboxRestart
      ? `It seems that you restarted sandbox "${selectedNetwork.displayName}". Reset all data, e.g. accounts, contracts, tokens, etc?`
      : `Are you sure you want to reset all data for ${selectedNetwork.displayName}? This will clear all accounts, balances, tokens, and contacts for this network.`

    if (window.confirm(message)) {
      // Check if the network ID has changed and update accordingly
      try {
        await resetStorageForNetwork(selectedNetwork.name)

        const currentNetwork = await NetworkStorage.getNetwork()
        const newNetworkId = await NetworkStorage.getNetworkId(currentNetwork.nodeUrl)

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
