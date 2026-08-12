import { createContext, useContext, ReactNode, useState, useEffect, useRef } from "react"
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
} from "@obsidion/sdk"
import { canonicalContractServiceVersion } from "../core/migration/generationRegistry"
import { BalanceStorage, NetworkStorage, TokenStorage } from "src/core"
import type { IStorageAdapter } from "src/core"
import { useAztecContext } from "./useAztecContext"
import { useStorageContext } from "./useStorageContext"
import { logger } from "src/utils/logger"

type VersionBump = "major" | "minor" | "patch" | "downgrade" | "none" | undefined

/** Addresses as they resolved: the config snapshot unioned with the applied oxide tuple. */
type EffectiveAddresses = Partial<Record<ContractName, string>>

/** How much each reset clears, so the widest pending one is the one the user is asked about. */
const RESET_RANK: Record<"patch" | "minor" | "major", number> = { patch: 0, minor: 1, major: 2 }

interface ResetConfirmationState {
  isOpen: boolean
  type: "minor" | "patch" | "major" | null
  contractService?: ContractService
  contractsChanged?: ContractName[]
  /** Profile mode: the addresses this confirmation records once accepted. */
  acceptedAddresses?: EffectiveAddresses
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
  // The profile-mode service THIS provider constructed. Every profile-mode behaviour keys on that
  // identity rather than on props: the v4 exit path adopts a registry-mode instance the props do
  // not describe, and an adopted instance keeps the adopted treatment whatever they say.
  const profileService = useRef<ContractService | null>(null)
  // One reconciliation in flight per service — StrictMode's double invocation and a tuple
  // arriving mid-run join the run already going rather than starting a second one.
  const reconciliation = useRef<{ service: ContractService; run: Promise<void> } | null>(null)
  // Suppresses state writes from an operation that outlives the provider. Declared ahead of the
  // effects that read it so a StrictMode remount restores it before any of them resume.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    // Set once this run commits to constructing, so the failure routing below reaches only the
    // profile construction path — an adopted instance, whose props may still say profile, keeps
    // today's behaviour.
    let profileConstruction = false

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
          await initFPC(existingInstance)
        }
        return
      }

      const profileMode = options.source === "profile"
      profileConstruction = profileMode
      if (profileMode) {
        // Provider-level backstop: the composition root resolves the profile against this same
        // network before it ever builds these options.
        assert(
          options.config,
          'ContractServiceProvider requires a config snapshot for source "profile"',
        )
        assert(
          options.config.network === network.type,
          `Config snapshot is for network "${options.config.network}" but the wallet is on ` +
            `"${network.type}"`,
        )
      }

      const newContractService = profileMode
        ? // The snapshot answers every address read, so no registry URL applies.
          ContractService.getInstance(
            storage,
            obsidionWallet.node,
            obsidionWallet.pxe,
            network.type as any,
            options,
          )
        : ContractService.getInstance(
            storage,
            obsidionWallet.node,
            obsidionWallet.pxe,
            network.type as any,
            options,
            options.addressRegistryURL,
          )

      logger.log("contract service created: ", newContractService?.getNetwork())

      if (profileMode) profileService.current = newContractService

      setContractService(newContractService)
      await initFPC(newContractService)

      try {
        const l1Addresses = await newContractService.getL1Addresses()
        if (options.onL1AddressesLoaded) {
          options.onL1AddressesLoaded(l1Addresses)
        }
      } catch (err) {
        logger.warn("Failed to load L1 addresses from registry:", err)
      }
    }
    initializeContractService().catch((error) => {
      // Rethrowing leaves registry mode with the unhandled rejection it produces today; profile
      // mode instead reaches the error boundary, which nothing in this fire-and-forget effect
      // would otherwise do.
      if (!profileConstruction) throw error
      logger.error("Failed to construct the contract service from the config snapshot:", error)
      if (mounted.current) setFatalError(error as Error)
    })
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
  // Profile mode replaces step 1 with reconcileProfileAddresses (its candidate
  // map already waits for the tuple) and keeps step 2, whose confirmation then
  // also records the map the new tuple produces.
  useEffect(() => {
    if (!contractService) return
    const profileMode = profileService.current === contractService
    const client = contractService.getOxideClient()
    // No manifest for this environment (sandbox). A profile without an oxide pointer still
    // reconciles below — its candidate map is the snapshot alone.
    if (!client && !profileMode) return

    let cancelled = false
    let previousTuple = client?.getCurrentTuple() ?? null
    let reconciledFirstTuple = false

    const openEnvRedeployReset = (acceptedAddresses?: EffectiveAddresses) => {
      openReset({
        isOpen: true,
        type: "patch",
        contractService,
        contractsChanged: [DEFAULT_CONTRACTS.assertedToken],
        acceptedAddresses,
      })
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

    const unsubscribe =
      client?.subscribe((tuple) => {
        if (cancelled) return
        const prev = previousTuple
        previousTuple = tuple
        if (!prev) {
          void (profileMode
            ? reconcileProfileAddresses(contractService)
            : reconcileFirstTuple(tuple))
          return
        }
        if (prev.portal !== tuple.portal || prev.l2Token !== tuple.l2Token) {
          logger.warn(
            "[ContractServiceProvider] oxide environment redeployed " +
              `(portal ${prev.portal} → ${tuple.portal}, l2Token ${prev.l2Token} → ${tuple.l2Token})`,
          )
          if (!profileMode) {
            openEnvRedeployReset()
            return
          }
          // Accepting this reset records the map the new tuple produces, so the change settles
          // here instead of re-prompting on the next boot.
          void (async () => {
            const acceptedAddresses = await readEffectiveAddresses(contractService)
            if (!cancelled) openEnvRedeployReset(acceptedAddresses)
          })()
        }
      }) ?? (() => {})

    void (async () => {
      if (!client) {
        await reconcileProfileAddresses(contractService)
        return
      }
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
      if (profileMode) {
        await reconcileProfileAddresses(contractService)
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
    // storageAdapter: the reconciliation persists through it, so it must not run without one.
  }, [contractService, storageAdapter])

  /**
   * Profile mode's cross-boot address-change detection: what this boot resolves, against what the
   * last accepted boot recorded. Registry mode's anchors are absent here — no persisted address
   * map, no tuple cache — so the record is the anchor, and it is written only once the addresses
   * are accepted (nothing changed, or the user confirmed the reset). It runs on every profile
   * boot: a profile can move an address with no app release, which no version bump would announce.
   *
   * Web multi-tab: the record is a plain get/set with no compare-and-swap, so two tabs are
   * last-writer-wins and one tab's confirmation suppresses the other's re-prompt on its next boot.
   * Accepted — the confirmation triggers cache cleanup, it does not arbitrate between tabs.
   */
  const reconcileProfileAddresses = (service: ContractService): Promise<void> => {
    // No adapter, no run to join: the record is the whole point, and a run created without one
    // would be memoised and re-joined by the render that finally has it.
    if (!storageAdapter) return Promise.resolve()
    const inFlight = reconciliation.current
    if (inFlight?.service === service) return inFlight.run
    const run = runProfileReconciliation(service, storageAdapter).finally(() => {
      if (reconciliation.current?.run === run) reconciliation.current = null
    })
    reconciliation.current = { service, run }
    return run
  }

  const runProfileReconciliation = async (service: ContractService, adapter: IStorageAdapter) => {
    try {
      const client = service.getOxideClient()
      if (client) {
        await client.initialize()
        // initialize() also resolves after a failed fetch (the client retries), and the snapshot
        // leaves assertedToken to the manifest — recording a map without it would accept an
        // address the wallet never resolved. Stay pending; the first tuple re-enters here.
        if (!client.getCurrentTuple()) return
      }

      const network = service.getNetwork()
      const candidate = await readEffectiveAddresses(service)
      // A missing record is not "nothing changed": the first profile boot of an upgraded install
      // is the boot whose registry-era caches are at stake, so it compares against the map the
      // registry left behind. A fresh install has none and simply records what it resolved.
      const baseline =
        (await readLastSeenAddresses(adapter, network)) ?? (await registryEraAddresses(storage))
      const contractsChanged = changedContracts(baseline, candidate)

      if (contractsChanged.length === 0) {
        // A run that outlived the provider must not record what it resolved: the addresses it read
        // belong to a service the app no longer uses.
        if (mounted.current) await writeLastSeenAddresses(adapter, network, candidate)
        return
      }

      logger.warn(
        "[ContractServiceProvider] config addresses moved since the last accepted boot " +
          `(${contractsChanged.join(", ")}); opening reset confirmation`,
      )
      if (!mounted.current) return
      openReset({
        isOpen: true,
        type: "patch",
        contractService: service,
        contractsChanged,
        acceptedAddresses: candidate,
      })
    } catch (error) {
      logger.warn("[ContractServiceProvider] profile address reconciliation failed:", error)
    }
  }

  /**
   * One writer for the confirmation slot, ordered by how much the reset clears. Two triggers can
   * coincide — a version bump and a manifest roll — and either direction of plain first- or
   * last-writer-wins loses something: dropping a larger reset skips a clear that confirming the
   * smaller one then marks as done via `setVersion`, while dropping the profile reset loses the
   * addresses it would have recorded.
   */
  const openReset = (next: ResetConfirmationState) => {
    setResetConfirmation((prev) => {
      if (!prev.isOpen) return next
      if (RESET_RANK[next.type ?? "patch"] <= RESET_RANK[prev.type ?? "patch"]) return prev
      // A wider reset supersedes a narrower one, carrying its accepted addresses so confirming the
      // survivor still records what the profile reconciliation resolved.
      return { ...next, acceptedAddresses: next.acceptedAddresses ?? prev.acceptedAddresses }
    })
  }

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
        // Profile mode's diff runs on every boot and owns any reset it opens, and there is no
        // registry document behind getAddressRegistryURL() to fetch.
        if (profileService.current === contractService) {
          await reconcileProfileAddresses(contractService)
          return
        }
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

      openReset({ isOpen: true, type: "patch", contractService, contractsChanged })
    } catch (error) {
      logger.error("Error fetching contract registry:", error)
      throw error
    }
  }

  const showMinorVersionBumpConfirmation = async () => {
    openReset({ isOpen: true, type: "minor" })
  }

  // A major bump means every contract may have changed, so drop the whole catalog
  // rather than checking entries one by one.
  const showMajorVersionBumpConfirmation = async (contractService: ContractService) => {
    openReset({
      isOpen: true,
      type: "major",
      contractService,
      contractsChanged: [...DEFAULT_CONTRACTS_NAME],
    })
  }

  /**
   * Confirming is not transactional: it clears caches, records the version and writes the accepted
   * addresses across several awaits, and a reset that opens mid-flight is not tracked through them.
   * Unreachable today — nothing in either app renders this dialog or calls these handlers — so the
   * fix belongs with whatever finally does, which needs a commit token the state alone cannot carry.
   */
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

    // Accepting the reset is what makes these addresses the recorded ones. Declining leaves the
    // record alone so the next boot re-prompts — in profile mode that is all declining defers,
    // since the snapshot serves the new addresses either way.
    const { acceptedAddresses, contractService: acceptedOn } = resetConfirmation
    if (acceptedAddresses && acceptedOn && storageAdapter) {
      await writeLastSeenAddresses(storageAdapter, acceptedOn.getNetwork(), acceptedAddresses)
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
    // Profile mode keeps no per-contract stored address to drop — the snapshot answers every read
    // regardless — and removeContract refuses to run against it.
    if (profileService.current !== contractService) {
      for (const contract of contractsChanged) {
        await contractService.removeContract(contract)
      }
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

/**
 * Where a profile boot records the addresses it accepted. Per network, so switching networks never
 * compares one network's addresses against another's.
 */
const lastSeenAddressesKey = (network: Network) =>
  `@obsidion/profile-addresses/last-seen/${network}`

const readLastSeenAddresses = async (
  storageAdapter: IStorageAdapter,
  network: Network,
): Promise<EffectiveAddresses | null> => {
  const raw = await storageAdapter.getItem(lastSeenAddressesKey(network))
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    // Shape-checked, not just parseable. `[]` parses fine and would read as a baseline where every
    // contract is absent — which compares equal to anything and records a moved address without
    // ever prompting. Anything unrecognized is treated as absent instead.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`expected an object, got ${Array.isArray(parsed) ? "an array" : typeof parsed}`)
    }
    const entries = Object.entries(parsed as Record<string, unknown>)
    if (!entries.every(([, address]) => typeof address === "string")) {
      throw new Error("every entry must be a contract name mapped to an address string")
    }
    return Object.fromEntries(entries) as EffectiveAddresses
  } catch (error) {
    // Unreadable counts as absent: the comparison then seeds from the registry-era map and
    // re-prompts, rather than silently accepting whatever the snapshot now says.
    logger.warn("[ContractServiceProvider] discarding unreadable last-seen addresses:", error)
    return null
  }
}

const writeLastSeenAddresses = (
  storageAdapter: IStorageAdapter,
  network: Network,
  addresses: EffectiveAddresses,
): Promise<void> => storageAdapter.setItem(lastSeenAddressesKey(network), JSON.stringify(addresses))

/** What every address read resolves to right now — snapshot plus oxide overlay. */
const readEffectiveAddresses = async (
  contractService: ContractService,
): Promise<EffectiveAddresses> => {
  const addresses: EffectiveAddresses = {}
  for (const contract of DEFAULT_CONTRACTS_NAME) {
    const address = await contractService.getContractAddress(contract)
    if (address) addresses[contract] = address.toString()
  }
  return addresses
}

/** The map a registry-mode install persisted — what the first profile boot compares against. */
const registryEraAddresses = async (
  storage: IContractServiceStorage,
): Promise<EffectiveAddresses> => {
  const addresses: EffectiveAddresses = {}
  for (const [contract, address] of (await storage.getContractAddressMap()).entries()) {
    addresses[contract] = address.toString()
  }
  return addresses
}

/**
 * Contracts whose address moved. Only one both sides carry counts: a contract the candidate does
 * not govern has nowhere to have moved to, and one the baseline never had has no stale cache.
 */
const changedContracts = (
  baseline: EffectiveAddresses,
  candidate: EffectiveAddresses,
): ContractName[] =>
  DEFAULT_CONTRACTS_NAME.filter(
    (contract) =>
      baseline[contract] && candidate[contract] && baseline[contract] !== candidate[contract],
  )

// when we have more complexity around fpc in the future
// fpc service in client should exist in which registration is handled via service base.
const initFPC = async (contractService: ContractService) => {
  // Sponsor FPC is optional gasless-fee infra — if it isn't in the registry or
  // on-chain yet, skip its registration and continue. It must NOT abort
  // contract-service init / boot (fees just fall back to another method).
  try {
    const sponsoredFPCAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.sponsorFPC,
    )
    if (!sponsoredFPCAddress) {
      logger.warn("Sponsored FPC address not found in registry — skipping sponsor FPC")
    } else {
      // Guarded: no-op when the PXE already has the instance + artifact.
      await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
      logger.log("Sponsor FPC registered at:", sponsoredFPCAddress.toString())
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
