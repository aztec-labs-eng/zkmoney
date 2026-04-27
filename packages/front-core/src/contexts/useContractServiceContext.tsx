import { createContext, useContext, ReactNode, useState, useEffect } from "react"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CONTRACT_SERVICE_VERSION,
  ContractName,
  ContractService,
  ContractServiceOptions,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  IContractServiceStorage,
  ObsidionWallet,
  EmailStorage,
  NetworkStorage,
  TokenStorage,
} from "@obsidion/sdk"
import { BalanceStorage } from "src/backend"
import { useAztecContext } from "./useAztecContext"
import { useStorageContext } from "./useStorageContext"

type VersionBump = "major" | "minor" | "patch" | "downgrade" | "none" | undefined

interface ResetConfirmationState {
  isOpen: boolean
  type: "minor" | "patch" | null
  contractService?: ContractService
  contractsChanged?: ContractName[]
}

interface ContractServiceContextProps {
  contractService: ContractService | null
  resetConfirmation: ResetConfirmationState
  handleResetConfirm: () => Promise<void>
  handleResetCancel: () => void
}

const ContractServiceContext = createContext<ContractServiceContextProps | undefined>(undefined)
ContractServiceContext.displayName = "ContractServiceContext"

export const ContractServiceProvider = ({
  children,
  storage,
  options,
}: {
  children: ReactNode
  storage: IContractServiceStorage
  options: ContractServiceOptions
}) => {
  const { storageAdapter } = useStorageContext()
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const [contractService, setContractService] = useState<ContractService | null>(null)
  const [versionToBump, setVersionToBump] = useState<VersionBump | undefined>(undefined)
  const [resetConfirmation, setResetConfirmation] = useState<ResetConfirmationState>({
    isOpen: false,
    type: null,
  })

  useEffect(() => {
    const initializeContractService = async () => {
      if (!obsidionWallet || !currentNetwork) return

      const network = await NetworkStorage.get().getNetwork()
      console.log("initializing contract service: ", network)

      let existingInstance
      try {
        existingInstance = ContractService.getInstance()
      } catch (error) {
        console.log("Error getting ContractService instance:", error)
        existingInstance = null
      }

      if (existingInstance) {
        // Network is immutable per ContractService instance; if callers ever need
        // a different network, they should construct a new instance (not mutate).
        if (!contractService) {
          setContractService(existingInstance)
        }
        return
      }

      const newContractService = ContractService.getInstance(
        storage,
        obsidionWallet.node,
        obsidionWallet.pxe,
        network.type as any,
        options,
        options.addressRegistryURL,
        options.artifactRegistryURL,
      )

      console.log("contract service created: ", newContractService?.getNetwork())

      setContractService(newContractService)
      await initFPC(obsidionWallet, newContractService)

      try {
        const l1Addresses = await newContractService.getL1Addresses()
        if (options.onL1AddressesLoaded) {
          options.onL1AddressesLoaded(l1Addresses)
        }
      } catch (err) {
        console.warn("Failed to load L1 addresses from registry:", err)
      }
    }
    initializeContractService()
  }, [obsidionWallet, currentNetwork])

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

      const contractsChanged: ContractName[] = []

      for (const contract of DEFAULT_CONTRACTS_NAME) {
        const contractData = contractsData[contract]
        const rawAddress = contractData?.address?.[contractService.getNetwork()]
        if (rawAddress && typeof rawAddress === "string") {
          const address = AztecAddress.fromString(rawAddress)
          const currentAddress = await contractService.getContractAddress(contract)
          if (currentAddress && !currentAddress.equals(address)) {
            contractsChanged.push(contract)
          }
        }
        const artifactHash = contractData?.artifactHash
        if (artifactHash) {
          const currentArtifactHash = await contractService.getArtifactHashForContract(contract)
          if (currentArtifactHash && currentArtifactHash !== artifactHash) {
            contractsChanged.push(contract)
          }
        }
      }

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
      if (storageAdapter) {
        await storageAdapter.clear()
      }
    }

    setResetConfirmation({ isOpen: false, type: null })
  }

  const handleResetCancel = () => {
    setResetConfirmation({ isOpen: false, type: null })
  }

  const performPatchVersionBump = async (
    contractService: ContractService,
    contractsChanged: ContractName[],
  ) => {
    if (contractsChanged.includes(DEFAULT_CONTRACTS.emailRegistry)) {
      await EmailStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.emailRegistry)
    }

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

  return (
    <ContractServiceContext.Provider
      value={{ contractService, resetConfirmation, handleResetConfirm, handleResetCancel }}
    >
      {children}
    </ContractServiceContext.Provider>
  )
}

export const useContractServiceContext = (): ContractServiceContextProps => {
  const context = useContext(ContractServiceContext)
  assert(context, "useContractServiceContext must be used within a ContractServiceProvider")
  return context
}

// when we have more complexity around fpc in the future
// fpc service in client should exist in which registration is handled via service base.
const initFPC = async (obsidionWallet: ObsidionWallet, contractService: ContractService) => {
  const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)

  const sponsoredFPCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  console.log("sponsoredFPCAddress: ", sponsoredFPCAddress?.toString())
  if (!sponsoredFPCAddress) {
    throw new Error("Sponsored FPC address not found")
  }

  const instance = await obsidionWallet.node.getContract(sponsoredFPCAddress)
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
    const obsidionFPCAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.obsidionFPC,
    )
    if (obsidionFPCAddress) {
      await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionFPC)
      console.log("ObsidionFPC registered at:", obsidionFPCAddress.toString())
    }
  } catch (e) {
    console.warn("Failed to register ObsidionFPC:", e)
  }
}

function getVersionBump(v1: string, v2: string): VersionBump {
  const parts1 = v1.split(".").map((x) => parseInt(x, 10))
  const parts2 = v2.split(".").map((x) => parseInt(x, 10))

  const len = Math.max(parts1.length, parts2.length)
  for (let i = 0; i < len; i++) {
    const num1 = i < parts1.length ? parts1[i] : 0
    const num2 = i < parts2.length ? parts2[i] : 0

    if (num2 > num1) {
      if (i === 0) return "major"
      if (i === 1) return "minor"
      return "patch"
    }

    if (num2 < num1) {
      return "downgrade"
    }
  }

  return "none"
}
