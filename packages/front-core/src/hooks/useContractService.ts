import { useState, useEffect } from "react"
import { useAztecContext, useStorageContext } from "src/contexts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CONTRACT_SERVICE_VERSION,
  ContractName,
  ContractService,
  ContractServiceOptions,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  getSponsoredFPCInstance,
  IContractServiceStorage,
  ObsidionWallet,
} from "@obsidion/sdk"
import {
  BalanceStorage,
  EmailStorage,
  IdentityStorage,
  LastJwkIdUpdateStorage,
  NetworkStorage,
  TokenStorage,
} from "src/backend"

type VersionBump = "major" | "minor" | "patch" | "downgrade" | "none" | undefined

interface ResetConfirmationState {
  isOpen: boolean
  type: "minor" | "patch" | null
  contractService?: ContractService
  contractsChanged?: ContractName[]
}

export const useContractService = (
  storage: IContractServiceStorage,
  options: ContractServiceOptions,
) => {
  const { storageAdapter } = useStorageContext()
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const [contractService, setContractService] = useState<ContractService | null>(null)
  const [versionToBump, setVersionToBump] = useState<VersionBump | undefined>(undefined)
  const [resetConfirmation, setResetConfirmation] = useState<ResetConfirmationState>({
    isOpen: false,
    type: null,
  })

  // useEffect(() => {
  //   const initializeContractService = async () => {
  //     if (!obsidionWallet || !currentNetwork || contractService) return

  //     try {

  //       const network = await NetworkStorage.get().getNetwork()
  //       console.log("initializing contract service: ", network)

  //       const contractService = ContractService.getInstance(
  //         storage,
  //         obsidionWallet.node,
  //         obsidionWallet.pxe,
  //         network.type as any,
  //         options,
  //         options.addressRegistryURL,
  //         options.artifactRegistryURL,
  //       )

  //       setContractService(contractService)

  //       await initFPC(obsidionWallet, contractService)
  //     } catch (err) {
  //       console.error("Initialization failed:", err)
  //       setContractService(null)
  //     }
  //   }
  //   initializeContractService()
  // }, [obsidionWallet, currentNetwork, contractService])

  useEffect(() => {
    const initializeContractService = async () => {
      if (!obsidionWallet || !currentNetwork) return

      const network = await NetworkStorage.get().getNetwork()
      console.log("initializing contract service: ", network)

      // Check if ContractService already exists
      let existingInstance

      try {
        existingInstance = ContractService.getInstance()
      } catch (error) {
        console.log("Error getting ContractService instance:", error)
        existingInstance = null
      }

      if (existingInstance) {
        // Network changed - update the existing instance
        const currentActiveNetwork = existingInstance.getActiveNetwork()
        console.log("currentActiveNetwork: ", currentActiveNetwork)
        console.log("network.type: ", network.type)
        if (currentActiveNetwork !== network.type) {
          console.log(`Switching ContractService from ${currentActiveNetwork} to ${network.type}`)
          await existingInstance.setActiveNetwork(
            obsidionWallet.node,
            obsidionWallet.pxe,
            network.type as any,
          )
          // Re-init FPC for new network
          await initFPC(obsidionWallet, existingInstance)
        }
        if (!contractService) {
          setContractService(existingInstance)
        }
        return
      }

      // First time initialization
      // ContractService.resetInstance()
      const newContractService = ContractService.getInstance(
        storage,
        obsidionWallet.node,
        obsidionWallet.pxe,
        network.type as any,
        options,
        options.addressRegistryURL,
        options.artifactRegistryURL,
      )

      console.log("contract service created: ", newContractService?.getActiveNetwork())

      setContractService(newContractService)
      await initFPC(obsidionWallet, newContractService)
    }
    initializeContractService()
  }, [obsidionWallet, currentNetwork]) // Remove contractService from deps!

  useEffect(() => {
    if (!contractService || !storageAdapter) return

    const detectVersionBump = async () => {
      const currentLocalVersion = await contractService.getVersion()
      const versionBump = getVersionBump(currentLocalVersion, CONTRACT_SERVICE_VERSION)
      setVersionToBump(versionBump)
    }

    detectVersionBump()
  }, [contractService, storageAdapter])

  useEffect(() => {
    if (!storageAdapter) return

    const performVersionBump = async () => {
      if (versionToBump === "downgrade" || versionToBump === "major" || versionToBump === "none") {
        // Not implemented yet
        return
      }
      if (versionToBump === "minor") {
        await showMinorVersionBumpConfirmation()
      }

      if (versionToBump === "patch") {
        if (!contractService) return
        await showPatchVersionBumpConfirmation(contractService)
      }
    }
    performVersionBump()
  }, [versionToBump, contractService, storageAdapter])

  const showPatchVersionBumpConfirmation = async (contractService: ContractService) => {
    try {
      const fetchFunction = contractService.getFetchFunction()
      const response = await fetchFunction(contractService.getAddressRegistryURL())

      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }

      const data = await response.json()
      const contractsData = data[CONTRACT_SERVICE_VERSION]

      if (!contractsData) {
        throw new Error(`No data found for version ${CONTRACT_SERVICE_VERSION} in registry`)
      }

      // Determine what contracts have changed
      const contractsChanged: ContractName[] = []

      for (const contract of DEFAULT_CONTRACTS_NAME) {
        const contractData = contractsData[contract]
        // address is a nested object in the registry
        const rawAddress = contractData?.address?.[contractService.getActiveNetwork()]
        if (rawAddress && typeof rawAddress === "string") {
          const address = AztecAddress.fromString(rawAddress)
          const currentAddress = await contractService.getContractAddress(contract)
          if (currentAddress && !currentAddress.equals(address)) {
            // if different, add to contractsChanged
            contractsChanged.push(contract)
          }
        }
        const artifactHash = contractData?.artifactHash
        if (artifactHash) {
          const currentArtifactHash = await contractService.getArtifactHashForContract(contract)
          if (currentArtifactHash && currentArtifactHash !== artifactHash) {
            // if different, add to contractsChanged
            contractsChanged.push(contract)
          }
        }
      }

      // Show confirmation modal instead of directly performing reset
      setResetConfirmation({
        isOpen: true,
        type: "patch",
        contractService,
        contractsChanged,
      })
    } catch (error) {
      console.error("Error fetching contract registry:", error)
      throw error
    }
  }

  const showMinorVersionBumpConfirmation = async () => {
    // Show confirmation modal instead of directly performing reset
    setResetConfirmation({
      isOpen: true,
      type: "minor",
    })
  }

  const handleResetConfirm = async () => {
    if (resetConfirmation.type === "patch" && resetConfirmation.contractService) {
      await performPatchVersionBump(
        resetConfirmation.contractService,
        resetConfirmation.contractsChanged || [],
      )
    } else if (resetConfirmation.type === "minor") {
      // perform minor version bump
      if (storageAdapter) {
        await storageAdapter.clear()
      }
    }

    setResetConfirmation({ isOpen: false, type: null })
  }

  const handleResetCancel = () => {
    setResetConfirmation({ isOpen: false, type: null })
  }

  // granular reset for patch version bump
  const performPatchVersionBump = async (
    contractService: ContractService,
    contractsChanged: ContractName[],
  ) => {
    // email registry
    if (contractsChanged.includes(DEFAULT_CONTRACTS.emailRegistry)) {
      await EmailStorage.get().clear()
      await LastJwkIdUpdateStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.emailRegistry)
    }

    // identity registry
    if (contractsChanged.includes(DEFAULT_CONTRACTS.identityRegistry)) {
      await IdentityStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.identityRegistry)
    }

    // token
    if (
      contractsChanged.includes(DEFAULT_CONTRACTS.WETH) ||
      contractsChanged.includes(DEFAULT_CONTRACTS.obsidionTokenBridge)
    ) {
      await BalanceStorage.get().clear()
      await TokenStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.WETH)
      await contractService.removeContract(DEFAULT_CONTRACTS.DAI)
      await contractService.removeContract(DEFAULT_CONTRACTS.USDC)
      await contractService.removeContract(DEFAULT_CONTRACTS.obsidionTokenBridge)
    }

    await contractService.setVersion(CONTRACT_SERVICE_VERSION)
  }

  // when we have more complexity around fpc in the future
  // fpc service in client should exist in which registration is handled via service base.
  const initFPC = async (obsidionWallet: ObsidionWallet, contractService: ContractService) => {
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)

    const sponsoredFPCAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.sponsorFPC,
    )
    console.log("sponsoredFPCAddress: ", sponsoredFPCAddress?.toString())
    if (!sponsoredFPCAddress) {
      throw new Error("Sponsored FPC address not found")
    }

    const instance = await obsidionWallet.node.getContract(sponsoredFPCAddress)
    // console.log("instance: ", instance)
    if (!instance) {
      throw new Error("Sponsored FPC instance not found")
    }
    await obsidionWallet.pxe.registerContract({
      instance: instance,
      artifact: artifact,
    })

    contractService.setContractAddress(DEFAULT_CONTRACTS.sponsorFPC, sponsoredFPCAddress)

    // Register ObsidionFPC from registry (if deployed on this network)
    try {
      const obsidionFPCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionFPC)
      if (obsidionFPCAddress) {
        await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionFPC)
        console.log("ObsidionFPC registered at:", obsidionFPCAddress.toString())
      }
    } catch (e) {
      console.warn("Failed to register ObsidionFPC:", e)
    }

    // Register ObsidionTokenBridge so the PXE can process incoming claim_private notes
    try {
      const bridgeAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionTokenBridge)
      if (bridgeAddress) {
        await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionTokenBridge)
        console.log("ObsidionTokenBridge registered at:", bridgeAddress.toString())
      }
    } catch (e) {
      console.warn("Failed to register ObsidionTokenBridge:", e)
    }
  }

  return {
    contractService,
    resetConfirmation,
    handleResetConfirm,
    handleResetCancel,
  }
}

function getVersionBump(v1: string, v2: string): VersionBump {
  // Split each version into numeric parts
  const parts1 = v1.split(".").map((x) => parseInt(x, 10))
  const parts2 = v2.split(".").map((x) => parseInt(x, 10))

  // Determine the maximum length—for missing indices, treat as 0
  const len = Math.max(parts1.length, parts2.length)
  for (let i = 0; i < len; i++) {
    const num1 = i < parts1.length ? parts1[i] : 0
    const num2 = i < parts2.length ? parts2[i] : 0

    if (num2 > num1) {
      // v2 is greater than v1 at index `i` → decide bump type by index
      if (i === 0) return "major"
      if (i === 1) return "minor"
      // i ≥ 2 (patch or deeper), treat anything beyond index 2 as a patch bump
      return "patch"
    }

    if (num2 < num1) {
      // v2 is less than v1 at index `i` → it's a downgrade
      return "downgrade"
    }

    // Otherwise, parts are equal at this index → continue to next
  }

  // If every numeric part matched exactly, versions are identical
  return "none"
}
