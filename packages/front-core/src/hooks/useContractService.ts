import { useState, useEffect } from "react"
import { useAztecContext, useStorageContext } from "src/contexts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CONTRACT_SERVICE_VERSION,
  ContractName,
  ContractService,
  DEFAULT_CONTRACTS,
  getObsidionDeployerFPCWallet,
  IContractServiceStorage,
  MYSC_CONTRACTS_DATA,
  ObsidionWallet,
} from "@obsidion/sdk"
import {
  BalanceStorage,
  EmailStorage,
  IdentityStorage,
  LastJwkIdUpdateStorage,
  NETWORK,
  NetworkStorage,
  TokenStorage,
} from "src/backend"
import { BaseAccount } from "@aztec/aztec.js/account"

type VersionBump = "major" | "minor" | "patch" | "downgrade" | "none" | undefined

interface ResetConfirmationState {
  isOpen: boolean
  type: "minor" | "patch" | null
  contractService?: ContractService
  contractsChanged?: ContractName[]
}

export const useContractService = (
  storage: IContractServiceStorage,
  useHardcodedArtifact: boolean,
  useLocalArtifactForToken: boolean,
) => {
  const { storageAdapter } = useStorageContext()
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const [obsidionDeployer, setObsidionDeployer] = useState<BaseAccount | undefined>(undefined)
  const [contractService, setContractService] = useState<ContractService | null>(null)
  const [versionToBump, setVersionToBump] = useState<VersionBump | undefined>(undefined)
  const [resetConfirmation, setResetConfirmation] = useState<ResetConfirmationState>({
    isOpen: false,
    type: null,
  })

  useEffect(() => {
    const initializeContractService = async () => {
      if (!obsidionWallet || !currentNetwork || contractService) return

      try {
        const network = await NetworkStorage.get().getNetwork()
        console.log("initializing contract service: ", network)
        setContractService(
          ContractService.getInstance(
            storage,
            obsidionWallet.node,
            obsidionWallet.pxe,
            network.type as any,
            {
              useHardcodedArtifact,
              useLocalArtifactForToken,
            },
          ),
        )
      } catch (err) {
        console.error("Initialization failed:", err)
        setContractService(null)
      }
    }
    initializeContractService()
  }, [obsidionWallet, currentNetwork, contractService])

  useEffect(() => {
    const initObsidionDeployer = async () => {
      if (!obsidionWallet || !contractService || !versionToBump) return

      // If the version isn't none, we don't need to initialize the obsidion deployer
      if (versionToBump !== "none") return

      const address = await contractService.getContractAddress(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
      )
      // TODO: does network type matter here?
      if (!address && contractService.getActiveNetwork() === NETWORK.SANDBOX) {
        console.log("No obsidion deployer address found, skipping...")
        return
      }

      try {
        await getObsidionDeployer(obsidionWallet)
      } catch (error) {
        console.log("Error initializing obsidion deployer", error)
      }
    }
    initObsidionDeployer()
  }, [obsidionWallet, contractService, versionToBump])

  const getObsidionDeployer = async (obsidionWallet: ObsidionWallet) => {
    const obsidionDeployer = await getObsidionDeployerFPCWallet(obsidionWallet)
    await obsidionWallet.setAccounts([obsidionDeployer])
    setObsidionDeployer(obsidionDeployer)
    console.log("obsidionDeployer", obsidionDeployer.getAddress().toString())
    return obsidionDeployer
  }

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

      const contracts = contractService.getContracts()
      for (const contract of contracts) {
        const contractData = contractsData[contract]
        // address is a nested object in the registry
        const rawAddress = contractData.address?.[contractService.getActiveNetwork()]
        if (rawAddress && typeof rawAddress === "string") {
          const address = AztecAddress.fromString(rawAddress)
          const currentAddress = await contractService.getContractAddress(contract)
          if (currentAddress && !currentAddress.equals(address)) {
            // if different, add to contractsChanged
            contractsChanged.push(contract)
          }
        }
        const artifactHash = contractData.artifactHash
        if (artifactHash) {
          const currentArtifactHash = await contractService.getArtifactHashForContract(contract)
          if (currentArtifactHash && currentArtifactHash !== artifactHash) {
            // if different, add to contractsChanged
            contractsChanged.push(contract)
          }
        }

        // special cases
        const obsidionDeployerFPCSigningKey =
          contractData.signingKey?.[contractService.getActiveNetwork()]
        if (obsidionDeployerFPCSigningKey) {
          const currentObsidionDeployerFPCSigningKey = await contractService.getMyscContractData(
            MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
          )
          if (
            currentObsidionDeployerFPCSigningKey &&
            currentObsidionDeployerFPCSigningKey !== obsidionDeployerFPCSigningKey
          ) {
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
    let obsidionDeployedUpdated = false
    if (contractsChanged.includes(DEFAULT_CONTRACTS.obsidionDeployerFPC)) {
      obsidionDeployedUpdated = true
      await await contractService.removeContract(DEFAULT_CONTRACTS.obsidionDeployerFPC)
      await contractService.setMyscContractData(
        MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
        "",
      )
    }

    // email registry
    if (obsidionDeployedUpdated || contractsChanged.includes(DEFAULT_CONTRACTS.emailRegistry)) {
      await EmailStorage.get().clear()
      await LastJwkIdUpdateStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.emailRegistry)
    }

    // identity registry
    if (obsidionDeployedUpdated || contractsChanged.includes(DEFAULT_CONTRACTS.identityRegistry)) {
      await IdentityStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.identityRegistry)
    }

    // email payment / account escrow
    if (contractsChanged.includes(DEFAULT_CONTRACTS.accountEscrow)) {
      await contractService.removeContract(DEFAULT_CONTRACTS.accountEscrow)
      await contractService.setMyscContractData(MYSC_CONTRACTS_DATA.burnerContract, false)
    }

    // token
    if (
      contractsChanged.includes(DEFAULT_CONTRACTS.WETH) ||
      contractsChanged.includes(DEFAULT_CONTRACTS.tokenDripper)
    ) {
      await BalanceStorage.get().clear()
      await TokenStorage.get().clear()
      await contractService.removeContract(DEFAULT_CONTRACTS.WETH)
      await contractService.removeContract(DEFAULT_CONTRACTS.DAI)
      await contractService.removeContract(DEFAULT_CONTRACTS.USDC)
      await contractService.removeContract(DEFAULT_CONTRACTS.tokenDripper)
    }

    await contractService.setVersion(CONTRACT_SERVICE_VERSION)
  }

  return {
    obsidionDeployer,
    setObsidionDeployer,
    contractService,
    resetConfirmation,
    handleResetConfirm,
    handleResetCancel,
    getObsidionDeployer,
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
