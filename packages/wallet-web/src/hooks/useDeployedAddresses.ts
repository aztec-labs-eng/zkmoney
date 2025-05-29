// import { useState, useEffect, useCallback } from "react"
// import { AddressStorage, DeployedContractAddresses } from "src/backend/services/storages/AddressStorage"
// import { useNetworkContext } from "src/contexts"
// import { registerContractFromObsidionPXE, resetStorageForNetwork } from "src/backend/services/storages/utils"

// const emptyDeployedAddresses: DeployedContractAddresses = {
//   obsidionDeployerFPC: "",
//   obsidionDeployerFPCSigningKey: "",
//   webauthnModule: "",
//   devModule: "",
//   dripper: "",
//   tokens: {
//     ETH: "",
//     DAI: "",
//     USDC: "",
//   },
//   fpcAddress: "",
//   emailRegistry: "",
//   identityRegistry: "",
//   burnerContract: false,
// }

// // Helper function to compare two address objects
// const addressesEqual = (a: DeployedContractAddresses, b: DeployedContractAddresses): boolean => {
//   return JSON.stringify(a) === JSON.stringify(b)
// }

// export const useDeployedAddresses = () => {
//   const { currentNetwork, pxe, aztecNode } = useNetworkContext()
//   const [addresses, setAddresses] = useState<DeployedContractAddresses>(emptyDeployedAddresses)
//   const [isLoading, setIsLoading] = useState(false)
//   const [error, setError] = useState<string | null>(null)
//   const [showResetModal, setShowResetModal] = useState(false)
//   const [deployerChangeInfo, setDeployerChangeInfo] = useState<{
//     oldDeployer: string
//     newDeployer: string
//   } | null>(null)

//   const checkAndUpdateAddresses = useCallback(async (forceRefresh: boolean = false) => {
//     if (!currentNetwork) {
//       setAddresses(emptyDeployedAddresses)
//       return
//     }

//     setIsLoading(true)
//     setError(null)

//     try {
//       console.log(`Checking addresses for network: ${currentNetwork.name}`)

//       // Check if we should fetch contracts for this network
//       if (!currentNetwork.fetchContracts) {
//         console.log(`Network ${currentNetwork.name} is configured not to fetch contracts`)
//         setAddresses(emptyDeployedAddresses)
//         return
//       }

//       // Get cached addresses first
//       const cachedAddresses = await AddressStorage.getCurrentNetworkAddresses()

//       // Fetch fresh addresses from server for comparison (without updating cache)
//       console.log("Comparing local cache with server addresses...")
//       const serverAddresses = await AddressStorage.fetchCurrentNetworkAddressesFromServer()

//       // Check if Obsidion deployer address has changed - this indicates a full redeployment
//       const deployerChanged = cachedAddresses?.obsidionDeployerFPC !== serverAddresses?.obsidionDeployerFPC

//       if (deployerChanged) {
//         console.log("Obsidion deployer address changed! This indicates a full redeployment.")
//         console.log("Old deployer:", cachedAddresses?.obsidionDeployerFPC)
//         console.log("New deployer:", serverAddresses?.obsidionDeployerFPC)

//         // Store the deployer change info and show the confirmation modal
//         setDeployerChangeInfo({
//           oldDeployer: cachedAddresses?.obsidionDeployerFPC || "",
//           newDeployer: serverAddresses?.obsidionDeployerFPC || "",
//         })
//         setShowResetModal(true)

//         // Keep using cached addresses until user confirms - don't update anything
//         setAddresses(cachedAddresses || emptyDeployedAddresses)
//         return
//       } else if (!addressesEqual(cachedAddresses || emptyDeployedAddresses, serverAddresses || emptyDeployedAddresses)) {
//         console.log("Some addresses differ but deployer is the same - updating cache only")
//         console.log("Cached:", cachedAddresses)
//         console.log("Server:", serverAddresses)

//         // Update cache with fresh addresses since some addresses differ
//         const updatedAddresses = await AddressStorage.refreshCurrentNetworkAddresses()
//         setAddresses(updatedAddresses || emptyDeployedAddresses)

//         // Don't re-register everything since deployer didn't change
//         console.log("Skipping PXE re-registration since deployer address unchanged")
//       } else {
//         console.log("All addresses match! Using cached addresses")
//         setAddresses(cachedAddresses || emptyDeployedAddresses)

//         // Still register in PXE if not already registered (for initial load)
//         if (pxe && aztecNode && cachedAddresses) {
//           console.log("Ensuring addresses are registered in PXE...")
//           try {
//             await registerContractFromObsidionPXE(pxe, aztecNode, currentNetwork)
//           } catch (pxeError) {
//             console.error("Failed to register cached contracts in PXE:", pxeError)
//             // Don't throw - address fetching succeeded, only PXE registration failed
//           }
//         }
//       }

//     } catch (err) {
//       console.error("Failed to fetch deployed addresses:", err)
//       setError(err instanceof Error ? err.message : "Failed to fetch addresses")
//       setAddresses(emptyDeployedAddresses)
//     } finally {
//       setIsLoading(false)
//     }
//   }, [currentNetwork, pxe, aztecNode])

//   // Check addresses when network changes (with force refresh for network switch)
//   useEffect(() => {
//     checkAndUpdateAddresses(true) // Force refresh when network changes
//   }, [currentNetwork?.name])

//   // Check addresses on component mount (compare local vs server)
//   useEffect(() => {
//     if (currentNetwork) {
//       checkAndUpdateAddresses(false) // Compare local vs server on mount
//     }
//   }, []) // Only run once on mount

//   // Helper functions to get specific addresses
//   const getTokenAddresses = useCallback(() => {
//     return addresses.tokens
//   }, [addresses.tokens])

//   const getWebAuthnModuleAddress = useCallback(() => {
//     return addresses.webauthnModule || ""
//   }, [addresses.webauthnModule])

//   const getDevModuleAddress = useCallback(() => {
//     return addresses.devModule || ""
//   }, [addresses.devModule])

//   const getFpcAddress = useCallback(() => {
//     return addresses.fpcAddress || ""
//   }, [addresses.fpcAddress])

//   const getEmailRegistryAddress = useCallback(() => {
//     return addresses.emailRegistry || ""
//   }, [addresses.emailRegistry])

//   const getIdentityRegistryAddress = useCallback(() => {
//     return addresses.identityRegistry || ""
//   }, [addresses.identityRegistry])

//   const getDripperAddress = useCallback(() => {
//     return addresses.dripper || ""
//   }, [addresses.dripper])

//   // Manual refresh function for testing
//   const refreshAddresses = useCallback(() => {
//     return checkAndUpdateAddresses(true)
//   }, [checkAndUpdateAddresses])

//   // Handle confirming the reset when deployer changes
//   const handleConfirmReset = useCallback(async () => {
//     if (!currentNetwork) return

//     try {
//       setIsLoading(true)
//       console.log("User confirmed reset. Resetting all local storage and re-registering contracts...")

//       // Reset all local storage for this network since it's a full redeployment
//       await resetStorageForNetwork(currentNetwork.name)

//       // Fetch fresh addresses after storage reset
//       const updatedAddresses = await AddressStorage.refreshCurrentNetworkAddresses()
//       setAddresses(updatedAddresses || emptyDeployedAddresses)

//       // Register updated addresses in PXE
//       if (pxe && aztecNode && updatedAddresses) {
//         console.log("Registering all contracts in PXE due to full redeployment...")
//         try {
//           await registerContractFromObsidionPXE(pxe, aztecNode, currentNetwork)
//         } catch (pxeError) {
//           console.error("Failed to register contracts in PXE after full reset:", pxeError)
//           // Don't throw - address fetching succeeded, only PXE registration failed
//         }
//       }

//       // Close modal and clear deployer change info
//       setShowResetModal(false)
//       setDeployerChangeInfo(null)

//       // Reload the page to ensure everything is fresh
//       console.log("Reloading page after successful reset...")
//       window.location.reload()

//     } catch (err) {
//       console.error("Failed to reset storage:", err)
//       setError(err instanceof Error ? err.message : "Failed to reset storage")
//       setIsLoading(false) // Only set loading to false on error, since we'll reload on success
//     }
//   }, [currentNetwork, pxe, aztecNode])

//   // Handle canceling the reset
//   const handleCancelReset = useCallback(() => {
//     console.log("User declined reset. Modal will remain open as app cannot function with old addresses.")

//     // Don't close the modal or clear deployer change info
//     // The app won't work properly with mismatched deployer addresses
//     // Modal will stay open until user confirms the reset
//   }, [])

//   return {
//     addresses,
//     isLoading,
//     error,
//     updateAddresses: checkAndUpdateAddresses,
//     refreshAddresses, // Manual force refresh
//     // Reset modal state
//     showResetModal,
//     deployerChangeInfo,
//     handleConfirmReset,
//     handleCancelReset,
//     // Helper functions
//     getTokenAddresses,
//     getWebAuthnModuleAddress,
//     getDevModuleAddress,
//     getFpcAddress,
//     getEmailRegistryAddress,
//     getIdentityRegistryAddress,
//     getDripperAddress,
//   }
// }
