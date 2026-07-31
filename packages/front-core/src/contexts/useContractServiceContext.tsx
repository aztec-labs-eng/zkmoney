import { createContext, useContext, ReactNode, useState, useEffect } from "react"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractName,
  ContractService,
  ContractServiceOptions,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  IContractServiceStorage,
  Network,
  ObsidionWallet,
  registerContractInPXE,
} from "@obsidion/sdk"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { canonicalContractServiceVersion } from "../core/migration/generationRegistry"
import { BalanceStorage, NetworkStorage, TokenStorage } from "src/core"
import { useAztecContext } from "./useAztecContext"
import { useStorageContext } from "./useStorageContext"
import { logger } from "src/utils/logger"

type VersionBump = "major" | "minor" | "patch" | "downgrade" | "none" | undefined

interface ResetConfirmationState {
  isOpen: boolean
  type: "minor" | "patch" | "major" | null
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
  // Mainnet-only hard boot error surfaced from the oxide manifest gate below.
  const [fatalError, setFatalError] = useState<Error | null>(null)

  useEffect(() => {
    const initializeContractService = async () => {
      if (!obsidionWallet || !currentNetwork) return

      const network = await NetworkStorage.get().getNetwork()
      logger.log("initializing contract service: ", network)

      let existingInstance
      try {
        existingInstance = ContractService.getInstance()
      } catch (error) {
        logger.log("Error getting ContractService instance:", error)
        existingInstance = null
      }

      if (existingInstance) {
        // Network is immutable per ContractService instance; if callers ever need
        // a different network, they should construct a new instance (not mutate).
        if (!contractService) {
          setContractService(existingInstance)
          // An adopted instance (v4 boot path installs the v4-generation
          // ContractService before this provider runs) still needs the FPC
          // PXE registrations — idempotent, so safe on any existing instance.
          await initFPC(obsidionWallet, existingInstance)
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

      logger.log("contract service created: ", newContractService?.getNetwork())

      setContractService(newContractService)
      await initFPC(obsidionWallet, newContractService)

      try {
        const l1Addresses = await newContractService.getL1Addresses()
        if (options.onL1AddressesLoaded) {
          options.onL1AddressesLoaded(l1Addresses)
        }
      } catch (err) {
        logger.warn("Failed to load L1 addresses from registry:", err)
      }
    }
    initializeContractService()
  }, [obsidionWallet, currentNetwork])

  // Oxide env-registry lifecycle. The provider owns this (not useAsset)
  // because it owns `setResetConfirmation` and the reset machinery:
  //   0. await initialize() — hydrate the tuple cache, attempt one live
  //      fetch (the client self-retries only while NO tuple exists).
  //   1. First-tuple reconciliation (R12) on the SEEDED value: a cached
  //      tuple can be applied before any subscriber exists, so waiting for
  //      a subscription event would miss it. tuple.l2Token vs the
  //      pre-overlay stored assertedToken = "persisted state predates a
  //      roll" (e.g. an install upgraded across an oxide env migration) →
  //      route through the existing patch-bump reset confirmation.
  //      First-tuple PORTAL differences are intentionally not compared:
  //      no user state keys on the portal (no PXE registrations/balances),
  //      the boot getL1Addresses() read is already overlaid, and a
  //      tuple-vs-registry portal delta is ordinary sync-cron lag.
  //   2. Subscribe: a tuple-to-tuple change in portal or l2Token is an
  //      environment redeploy → same reset confirmation. enclaveUrl-only
  //      changes are not the provider's business (useAsset reconnects).
  useEffect(() => {
    if (!contractService) return
    const client = contractService.getOxideClient()
    if (!client) return // no manifest for this environment (sandbox)

    let cancelled = false
    let previousTuple = client.getCurrentTuple()
    let reconciledFirstTuple = false

    const openEnvRedeployReset = () => {
      // Functional update: never stomp an already-open confirmation (a
      // version-bump dialog and a manifest roll can coincide).
      setResetConfirmation((prev) =>
        prev.isOpen
          ? prev
          : {
              isOpen: true,
              type: "patch",
              contractService,
              contractsChanged: [DEFAULT_CONTRACTS.assertedToken],
            },
      )
    }

    const reconcileFirstTuple = async (tuple: { l2Token: string }) => {
      if (reconciledFirstTuple) return
      reconciledFirstTuple = true
      try {
        const stored = await contractService.getRegistryContractAddress(
          DEFAULT_CONTRACTS.assertedToken,
        )
        if (cancelled || !stored) return
        if (!stored.equals(AztecAddress.fromStringUnsafe(tuple.l2Token))) {
          logger.warn(
            "[ContractServiceProvider] persisted token address predates the oxide tuple — " +
              `stored=${stored.toString()} manifest=${tuple.l2Token}; opening reset confirmation`,
          )
          openEnvRedeployReset()
        }
      } catch (error) {
        logger.warn("[ContractServiceProvider] first-tuple reconciliation failed:", error)
      }
    }

    const unsubscribe = client.subscribe((tuple) => {
      if (cancelled) return
      const prev = previousTuple
      previousTuple = tuple
      if (!prev) {
        void reconcileFirstTuple(tuple)
        return
      }
      if (prev.portal !== tuple.portal || prev.l2Token !== tuple.l2Token) {
        logger.warn(
          "[ContractServiceProvider] oxide environment redeployed " +
            `(portal ${prev.portal} → ${tuple.portal}, l2Token ${prev.l2Token} → ${tuple.l2Token})`,
        )
        openEnvRedeployReset()
      }
    })

    void (async () => {
      await client.initialize()
      if (cancelled) return
      // Mainnet: a wrong/partial/mismatched-gitSha manifest leaves the client
      // with no applied tuple and failureMode "manifest-incompatible". Surface a
      // hard boot error rather than silently degrading to empty registry rows
      // with real funds. Gated on mainnet so testnet/sandbox are unchanged; a
      // transient "fetch-failed" is NOT fatal (the client retries).
      if (
        contractService.getNetwork() === Network.MAINNET &&
        !client.getCurrentTuple() &&
        client.getResolutionState().failureMode === "manifest-incompatible"
      ) {
        setFatalError(
          new Error(
            "Mainnet oxide manifest is incompatible (wrong schema, missing required field, or " +
              "gitSha mismatch). Refusing to boot against empty registry rows.",
          ),
        )
        return
      }
      const seeded = client.getCurrentTuple()
      if (seeded) {
        previousTuple = seeded
        await reconcileFirstTuple(seeded)
      }
    })()

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [contractService])

  useEffect(() => {
    if (!contractService || !storageAdapter) return

    const detectVersionBump = async () => {
      const currentLocalVersion = await contractService.getVersion()
      const versionBump = getVersionBump(currentLocalVersion, canonicalContractServiceVersion())
      setVersionToBump(versionBump)
    }

    detectVersionBump()
  }, [contractService, storageAdapter])

  useEffect(() => {
    if (!storageAdapter) return

    const performVersionBump = async () => {
      if (versionToBump === "none") return
      if (versionToBump === "downgrade") {
        // A downgrade ships older contracts than the saved addresses were cached
        // against, so those addresses may not exist anymore. Refuse to boot rather
        // than call contracts that may be gone.
        setFatalError(
          new Error("Wallet downgrade detected. Reinstall the matching wallet version."),
        )
        return
      }
      if (versionToBump === "minor") {
        await showMinorVersionBumpConfirmation()
        return
      }
      if (!contractService) return
      // A major bump changes contracts by design, so refresh all of them; a patch
      // refreshes only the ones whose address actually changed.
      if (versionToBump === "major") {
        await showMajorVersionBumpConfirmation(contractService)
        return
      }
      if (versionToBump === "patch") {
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
      const contractsData = data[canonicalContractServiceVersion()]

      if (!contractsData) {
        throw new Error(
          `No data found for version ${canonicalContractServiceVersion()} in registry`,
        )
      }

      const contractsChanged: ContractName[] = []

      for (const contract of DEFAULT_CONTRACTS_NAME) {
        const contractData = contractsData[contract]
        const rawAddress = contractData?.address?.[contractService.getNetwork()]
        if (rawAddress && typeof rawAddress === "string") {
          const address = AztecAddress.fromStringUnsafe(rawAddress)
          // Compare registry-vs-PRE-OVERLAY-stored: with the oxide overlay
          // active, getContractAddress returns the manifest l2Token for
          // assertedToken/BOLD, which would flag a bogus "changed" against
          // an unchanged registry on every launch.
          const currentAddress = await contractService.getRegistryContractAddress(contract)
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
      logger.error("Error fetching contract registry:", error)
      throw error
    }
  }

  const showMinorVersionBumpConfirmation = async () => {
    setResetConfirmation({
      isOpen: true,
      type: "minor",
    })
  }

  // A major bump means every contract may have changed, so drop the whole catalog
  // rather than checking entries one by one.
  const showMajorVersionBumpConfirmation = async (contractService: ContractService) => {
    setResetConfirmation({
      isOpen: true,
      type: "major",
      contractService,
      contractsChanged: [...DEFAULT_CONTRACTS_NAME],
    })
  }

  const handleResetConfirm = async () => {
    if (
      (resetConfirmation.type === "patch" || resetConfirmation.type === "major") &&
      resetConfirmation.contractService
    ) {
      await performContractRefresh(
        resetConfirmation.contractService,
        resetConfirmation.contractsChanged || [],
      )
      // Refresh wallet-mobile's module-level L1 copy (setL1Addresses →
      // getL1Portal()/getL1Token()) so a confirmed env-redeploy reset
      // doesn't leave deposit flows pointed at a dead portal until the
      // next app restart. getL1Addresses is overlay-aware, so this hands
      // out the manifest values.
      if (options.onL1AddressesLoaded) {
        try {
          const l1Addresses = await resetConfirmation.contractService.getL1Addresses()
          options.onL1AddressesLoaded(l1Addresses)
        } catch (error) {
          logger.warn("Failed to refresh L1 addresses after reset:", error)
        }
      }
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

  // Tokens whose cached balances and lists must be cleared when their address changes.
  const TOKEN_CONTRACTS: readonly ContractName[] = [DEFAULT_CONTRACTS.assertedToken]

  // Drop every changed contract from the cache, then save the new version. Dropping all
  // of them (not a fixed few) keeps this in sync with what was detected. Only record the
  // version once every contract is dropped: if a removeContract fails we bail before
  // recording it, so the next launch re-detects and retries instead of marking the bump
  // done with stale addresses still cached.
  const performContractRefresh = async (
    contractService: ContractService,
    contractsChanged: ContractName[],
  ) => {
    if (contractsChanged.some((contract) => TOKEN_CONTRACTS.includes(contract))) {
      await BalanceStorage.get().clear()
      await TokenStorage.get().clear()
    }
    for (const contract of contractsChanged) {
      await contractService.removeContract(contract)
    }
    await contractService.setVersion(canonicalContractServiceVersion())
  }

  // Brick loudly on a fatal mainnet manifest incompatibility — the nearest error
  // boundary renders it instead of the app running against empty registry rows.
  if (fatalError) throw fatalError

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
  // Sponsor FPC is optional gasless-fee infra — if it isn't in the registry or
  // on-chain yet, skip its registration and continue. It must NOT abort
  // contract-service init / boot (fees just fall back to another method).
  try {
    const sponsoredFPCAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.sponsorFPC,
    )
    logger.log("sponsoredFPCAddress: ", sponsoredFPCAddress?.toString())
    if (!sponsoredFPCAddress) {
      logger.warn("Sponsored FPC address not found in registry — skipping sponsor FPC")
    } else {
      const instance = await obsidionWallet.node.getContract(sponsoredFPCAddress)
      if (!instance) {
        logger.warn("Sponsored FPC instance not found on node — skipping sponsor FPC")
      } else {
        const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
        // ⚠️ TEMP DIAGNOSTIC (dual-generation artifact debugging) — revert after.
        // Hash computed with the v5 stdlib — may throw on a v4-loaded
        // artifact; never let the diagnostic break registration.
        const artifactHash = await computeArtifactHash(artifact)
          .then((h) => h.toString())
          .catch((e) => `unavailable (${e instanceof Error ? e.message : e})`)
        logger.log(
          `[initFPC] sponsorFPC artifact.name=${artifact.name}` +
            ` computed artifactHash=${artifactHash}` +
            ` instance class=${instance.currentContractClassId.toString()}`,
        )
        await registerContractInPXE(obsidionWallet.pxe, instance, artifact)
        contractService.setContractAddress(DEFAULT_CONTRACTS.sponsorFPC, sponsoredFPCAddress)
      }
    }
  } catch (e) {
    console.warn("Failed to register sponsor FPC:", e)
  }

  // Register ObsidionFPC from registry (if deployed on this network)
  try {
    const obsidionFPCAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.obsidionFPC,
    )
    if (obsidionFPCAddress) {
      await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionFPC)
      logger.log("ObsidionFPC registered at:", obsidionFPCAddress.toString())
    }
  } catch (e) {
    logger.warn("Failed to register ObsidionFPC:", e)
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
