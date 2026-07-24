import { useEffect, useState } from "react"
import {
  AccountStorage,
  NetworkStorage,
  selectRecoveredMskFrom,
  canonicalGenerationStack,
  manifestCanonicalVersion,
} from "src/core"
import {
  TESTNET_TIMEOUT,
  ObsidionAccount,
  ObsidionWallet,
  AUTH_TYPE,
  AlphaAuthService,
  AlphaAuthProvider,
  // Used only by the temporarily-disabled recoverSigningKey (see below):
  // buildRecoveryTxRequest,
  // ContractService,
  // DEFAULT_CONTRACTS,
  // proveTxWithProgress,
} from "@obsidion/sdk"
// Used only by the temporarily-disabled recoverSigningKey (see below):
// import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { useAztecContext } from "src/contexts"
import { completeAddressWireFormat, isDefined } from "src/utils"
import { assert } from "ts-essentials"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/foundation/curves/bn254"
import { logger } from "src/utils/logger"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { waitForTx } from "@aztec/aztec.js/node"

export type UseAuthenticator = () => {
  showUnlockModal: boolean
  authService: AlphaAuthService | undefined
}

/**
 * A frozen (older-generation) account-address derivation, injected from the
 * platform layer so front-core stays free of any generation-snapshot import.
 * Present only on a build that ships a frozen generation; absent ⇒ recovery is
 * canonical-only and byte-identical to the pre-restore behavior.
 */
export interface FrozenRestoreDeriver {
  /** The frozen generation's on-chain rollup version (for the restore marker). */
  version: number
  /** Pure, side-effect-free derivation of the frozen-class address from an MSK. */
  deriveAddress: (msk: Fr) => Promise<string>
}

export const useAccount = (
  useAuthenticator: UseAuthenticator,
  frozenRestoreDeriver?: FrozenRestoreDeriver,
) => {
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [obsidionAccount, setObsidionAccount] = useState<ObsidionAccount | undefined>()
  const [callingGetAccountContract, setCallingGetAccountContract] = useState<boolean>(false)
  /**
   * Non-empty when the most recent unlock attempt failed (Face ID
   * cancelled, biometric mismatch, or any auth-service error). Consumers
   * (e.g. the boot loading screen) can render this and call
   * `retryUnlock()` to invoke another Face ID prompt without forcing a
   * full app restart.
   */
  const [unlockError, setUnlockError] = useState<string | undefined>(undefined)

  const { obsidionWallet } = useAztecContext()
  const { showUnlockModal, authService } = useAuthenticator()

  useEffect(() => {
    const _getAccountContract = async () => {
      const accountExists = await AccountStorage.get().hasAccount()
      setAccountExists(accountExists)

      if (
        obsidionWallet &&
        authService &&
        obsidionAccount === undefined &&
        accountExists &&
        !showUnlockModal
      ) {
        const recoveredObsidionAccount = await getAccountContract()
        if (!isDefined(recoveredObsidionAccount, "obsidionAccount")) return
        setObsidionAccount(recoveredObsidionAccount)
      }
    }

    _getAccountContract()
  }, [obsidionWallet, obsidionAccount, showUnlockModal, authService])

  const getAccountContract = async (service?: AlphaAuthService) => {
    setCallingGetAccountContract(true)

    if (callingGetAccountContract) {
      logger.log("callingGetAccountContract is true, returning")
      return
    }

    // Clear any previous unlock error — if this attempt fails the catch
    // block below sets a fresh message; if it succeeds the state stays
    // cleared.
    setUnlockError(undefined)

    logger.log("getAccountContract...")
    const currentAccount = await AccountStorage.get().getAccount()

    service = service || authService

    if (
      !isDefined(currentAccount, "currentAccount") ||
      !isDefined(obsidionWallet, "obsidionWallet") ||
      !isDefined(service, "authService")
    ) {
      return
    }

    try {
      const authProvider = await service.getAuthProvider()
      if (!isDefined(authProvider, "authProvider not found")) return

      const secretKey = await service.getSecretKey()
      if (!isDefined(secretKey, "secretKey")) {
        // Mobile auth service returns `undefined` (not throws) when Face ID
        // is cancelled or fails — surface a retryable error so the UI can
        // prompt the user to try again instead of getting stuck.
        setUnlockError("Authentication failed. Tap retry to unlock your account.")
        return
      }

      // front-core's `CompleteAddress` is the nightly (v5) parser — the 288-byte
      // layout. A v4 (320-byte) address parsed here silently misaligns the
      // publicKeys (→ off-curve `ivpkM`, a cryptic downstream crash). Gated on
      // canonical stack: only the v5 stack parses 288B blobs and persists a
      // rewrite; v4-canonical still skips a nightly misparse / re-derives via
      // the live wallet but leaves AccountStorage alone.
      const stack = canonicalGenerationStack()
      let storedCompleteAddress: CompleteAddress | undefined = undefined
      const storedFormat = currentAccount.completeAddress
        ? completeAddressWireFormat(currentAccount.completeAddress)
        : "unknown"
      if (stack === "v5" && currentAccount.completeAddress && storedFormat === "v5") {
        storedCompleteAddress = await CompleteAddress.fromString(currentAccount.completeAddress)
      } else if (currentAccount.completeAddress) {
        // Do not pass the blob through the nightly parser (wrong size or v4-canonical).
        if (stack === "v5") {
          const byteLength = currentAccount.completeAddress.replace(/^0x/i, "").length / 2
          console.log(
            `[Account restore] stored completeAddress is ${storedFormat} (${byteLength}B) on canonical v5 — ` +
              `re-deriving via the generation wallet instead of mis-parsing`,
          )
        }
      }

      const obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        authProvider,
        {
          completeAddress: storedCompleteAddress,
          register: true,
        },
      )
      logger.log(
        "obsidionAccount in getAccountContract: ",
        obsidionAccount?.getAddress().toString(),
      )

      if (stack === "v5" && obsidionAccount && storedFormat !== "v5") {
        const derived = obsidionAccount.getCompleteAddress().toString()
        if (derived !== currentAccount.completeAddress) {
          await AccountStorage.get().setAccount({
            ...currentAccount,
            completeAddress: derived,
          })
          console.log(
            `[Account restore] rewrote stored completeAddress to v5 wire form (${completeAddressWireFormat(
              derived,
            )})`,
          )
        }
      }

      return obsidionAccount
    } catch (error) {
      logger.error("Failed to get obsidion account: ", error)
      setUnlockError(error instanceof Error ? error.message : "Failed to unlock account.")
      return
    } finally {
      setCallingGetAccountContract(false)
    }
  }

  /**
   * Re-attempt unlocking the account after a failed Face ID / biometric
   * prompt. Calls `getAccountContract` (which triggers a fresh
   * `getSecretKey` → Face ID prompt) and installs the recovered account
   * on success. The auth service is a process singleton with no cached
   * MSK after failure, so calling `getSecretKey` again surfaces a new
   * biometric prompt.
   */
  const retryUnlock = async (): Promise<void> => {
    const recoveredObsidionAccount = await getAccountContract()
    if (isDefined(recoveredObsidionAccount, "obsidionAccount")) {
      setObsidionAccount(recoveredObsidionAccount)
    }
  }

  const createAccount = async (
    isImport: boolean,
    _authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    accountName?: string,
    credentialId?: string,
    opts?: {
      /** CREATE dispatch: "combined" presents both (iOS 26.4+), the forced variants
       * back the fallback button. Default platform. */
      mode?: "combined" | "platform" | "security-key"
      replaceCurrentWallet?: boolean
      /** Post-detect/pre-deploy hook: when a fresh CREATE resolves to a security
       * key, await acknowledgement of the no-backup warning before any on-chain
       * deploy. Returning false aborts (only an orphan passkey remains). */
      onSecurityKeyDetected?: () => Promise<boolean>
      /** IMPORT only: fired once the recovered key is matched, reporting WHICH
       * generation's address derivation matched. A `"frozen"` kind means an
       * older-era account is being restored — the caller skips its own
       * canonical stale-address check. */
      onGenerationMatched?: (kind: "canonical" | "frozen", version: number) => void
    },
  ): Promise<ObsidionAccount> => {
    updateStatus(`${isImport ? "Recovering" : "Creating"} passkey...`)

    logger.log("createAccount...")
    if (!accountName) accountName = "Account 1"

    assert(obsidionWallet, "wallet not found")
    assert(authService, "authService not found")

    let obsidionAccount: ObsidionAccount
    if (isImport) {
      const recovered = await authService.recoverPasskey(credentialId)

      // R10 verify-before-commit: pick the candidate whose derived account
      // address matches the stored one (fail closed otherwise), then commit —
      // the ONLY Keychain reseed point. Every `derive` is the pure,
      // side-effect-free address derivation, so it never registers a wrong
      // account. The canonical (current-generation) derivation is tried first;
      // an injected frozen derivation lets a cache-cleared older-era owner
      // restore, since their stored address is that generation's class.
      updateStatus(`Verifying recovered key...`)
      const { secretKey, matched } = await selectRecoveredMskFrom(recovered, [
        {
          kind: "canonical" as const,
          version: manifestCanonicalVersion(),
          derive: async (msk: Fr) => (await obsidionWallet.deriveAccountAddress(msk)).toString(),
        },
        ...(frozenRestoreDeriver
          ? [
              {
                kind: "frozen" as const,
                version: frozenRestoreDeriver.version,
                derive: frozenRestoreDeriver.deriveAddress,
              },
            ]
          : []),
      ])

      // No-anchor guard: a security-key recover with no expected address commits
      // "the wallet this key roots" and OVERWRITES the single MSK Keychain slot.
      // Only allow it when the device has no current wallet (or with an explicit
      // replace flag from the UI), so it can't silently switch the active wallet.
      if (recovered.authenticatorType === "security-key" && !recovered.expectedAddress) {
        const deviceHasWallet = await AccountStorage.get().hasAccount()
        if (deviceHasWallet && !opts?.replaceCurrentWallet) {
          throw new Error(
            "This device already has a wallet. Recovering a different security key here would " +
              "replace it — confirm 'replace this device's wallet' to proceed.",
          )
        }
      }

      // Restore-scoped replace guard: a frozen match means an older-era owner is
      // restoring. If this device already holds a DIFFERENT live wallet, require
      // explicit replace confirmation before overwriting the single MSK slot — an
      // ordinary same-generation login (matched.kind === "canonical") is untouched.
      if (matched.kind === "frozen") {
        const current = await AccountStorage.get().getAccount()
        if (current && recovered.expectedAddress) {
          const currentL2 = (await CompleteAddress.fromString(current.completeAddress)).address
            .toString()
            .toLowerCase()
          if (
            currentL2 !== recovered.expectedAddress.toLowerCase() &&
            !opts?.replaceCurrentWallet
          ) {
            throw new Error(
              "This device already has a different wallet. Restoring your v4 account here would " +
                "replace it — confirm 'replace this device's wallet' to proceed.",
            )
          }
        }
      }

      await authService.commitSecret({ secretKey, authProvider: recovered.authProvider })

      updateStatus(`Creating imported account...`)

      obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        recovered.authProvider,
        { register: true },
      )

      await storeAccount(
        obsidionAccount,
        accountName,
        recovered.credentialId,
        recovered.pubkey,
        recovered.authenticatorType,
      )
      opts?.onGenerationMatched?.(matched.kind, matched.version)
      setObsidionAccount(obsidionAccount)
      return obsidionAccount
    } else {
      try {
        // The MSK comes out of credential creation, never in: mobile derives
        // it from the passkey's PRF output (regenerable at login from the
        // credential itself); the test-mode service mints its own.
        const {
          authProvider,
          credentialId,
          pubkey,
          secretKey,
          prfSlot,
          prfAaguid,
          authenticatorType,
        } = await authService.createPasskey(accountName, updateStatus, {
          mode: opts?.mode,
        })

        // No-backup acknowledgement gate (R4): a security-key wallet has no iCloud
        // backup. Fire AFTER the class is detected and BEFORE the on-chain deploy,
        // so a decline leaves only an orphan passkey — no on-chain account, no
        // recovery record, no committed MSK. (Below 26.4 a security key is never
        // offered, so this never triggers there; a caller with no callback proceeds.)
        if (authenticatorType === "security-key") {
          const acknowledged = (await opts?.onSecurityKeyDetected?.()) ?? true
          if (!acknowledged) {
            const declined = new Error("Security-key wallet creation was cancelled")
            declined.name = "SecurityKeyWarningDeclined"
            throw declined
          }
        }

        obsidionAccount = await obsidionWallet.createObsidionAccount(secretKey, authProvider, {
          timeout: (await NetworkStorage.get().isProd()) ? TESTNET_TIMEOUT : undefined,
          updateStatus,
        })

        const l2Address = obsidionAccount.getAddress().toString()
        logger.log("Account created at:", l2Address)

        // REQUIRED before committing the MSK: persist the recovery record so a
        // fresh-device recover has an address to verify against. A failure
        // aborts onboarding (retryable) — never an account without a record.
        updateStatus("Securing recovery info...")
        await authService.recordRecoveryMetadata({
          credentialId,
          pubkey,
          l2Address,
          prfSlot,
          prfAaguid,
          isMskRoot: true,
          authenticatorType,
        })
        updateStatus("Securing your master key...")
        await authService.commitSecret({ secretKey, authProvider })

        await storeAccount(obsidionAccount, accountName, credentialId, pubkey, authenticatorType)
        setObsidionAccount(obsidionAccount)
        return obsidionAccount
      } catch (error) {
        logger.error("Failed to create obsidion account:", error)
        throw error
      }
    }
  }

  const storeAccount = async (
    obsidionAccount: ObsidionAccount,
    accountName: string,
    credentialId: string,
    pubkey: string,
    authenticatorType?: "platform" | "security-key",
  ) => {
    logger.log("addWebauthnAccount...")
    await AccountStorage.get().addWebauthnAccount(
      accountName,
      obsidionAccount.getCompleteAddress().toString(),
      { credentialId, pubkey, ...(authenticatorType ? { authenticatorType } : {}) },
    )
  }

  const getSecretKey = async (): Promise<Fr | undefined> => {
    return authService?.getSecretKey()
  }

  /**
   * Recover the signing key by generating a new passkey and submitting
   * a self-service recovery transaction to the account contract.
   *
   * Assumes the master secret key is available (stored in Keychain).
   * The recovery entrypoint proves MSK knowledge and enables the new key on-chain.
   */
  const recoverSigningKey = async (updateStatus?: (status: string) => void): Promise<boolean> => {
    // Temporarily disabled for the mainnet launch: recovery pays its fee through
    // the SponsorFPC (fee_entrypoint_private), which is not deployed on mainnet.
    // Re-enable by uncommenting the body below once SponsorFPC is available, or
    // repoint the fee call to ObsidionFPC.
    updateStatus?.("Recovery is temporarily unavailable.")
    return false

    /* Temporarily disabled — see note above.
    assert(obsidionWallet, "wallet not found")
    assert(authService, "authService not found")
    assert(obsidionAccount, "account not found")

    try {
      // 1. Load master secret key. Beyond the availability check, this warms
      // the auth service's MSK cache — the rotation contract of
      // `createPasskey` (keep the existing MSK, ignore the new credential's
      // PRF) is keyed off that warm cache.
      updateStatus?.("Loading master secret key...")
      const secretKey = await authService.getSecretKey()
      if (!secretKey) throw new Error("Master secret key not available")

      // 2. Create a new passkey (generates fresh WebAuthn credential)
      updateStatus?.("Creating new passkey...")
      const currentAccount = await AccountStorage.get().getAccount()
      const accountName = currentAccount?.name ?? "Recovered Account"
      const { authProvider, credentialId, pubkey } = await authService.createPasskey(
        accountName,
        updateStatus,
      )

      // 3. Get the new public key for the recovery tx
      const [newPubKeyX, newPubKeyY] = await authProvider.getPubkeys()

      // 4. Build the self-service recovery TxExecutionRequest
      updateStatus?.("Building recovery transaction...")
      const nodeInfo = await obsidionWallet.node.getNodeInfo()
      const minFees = await obsidionWallet.node.getCurrentMinFees()
      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: minFees,
        gasLimits: Gas.from(nodeInfo.txsLimits.gas),
      })

      // Build fee call to our custom SponsorFPC (fee_entrypoint_private)
      const fpcAddress = await ContractService.getInstance().getContractAddress(
        DEFAULT_CONTRACTS.sponsorFPC,
      )
      if (!fpcAddress) throw new Error("SponsorFPC address not found")
      const feeLimit = gasSettings.getFeeLimit()
      const feeSetupCall = FunctionCall.from({
        name: "fee_entrypoint_private",
        to: fpcAddress,
        selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
        type: FunctionType.PRIVATE,
        hideMsgSender: false,
        isStatic: false,
        args: [feeLimit, Fr.random()],
        returnTypes: [],
      })

      // Check if account is initialized — use setup variant if not
      const isInitialized = await obsidionAccount.getIsInitialized()

      const txRequest = await buildRecoveryTxRequest(
        obsidionAccount.getAddress(),
        secretKey,
        newPubKeyX,
        newPubKeyY,
        gasSettings,
        nodeInfo.l1ChainId,
        nodeInfo.rollupVersion,
        0, // EXTERNAL — SponsorFPC pays
        feeSetupCall,
        !isInitialized, // use recover_account_setup if not initialized
      )

      // 5. Submit directly to PXE (no signing key needed)
      updateStatus?.("Proving recovery transaction...")
      const provenTx = await proveTxWithProgress(
        obsidionWallet.pxe,
        txRequest,
        {
          scopes: [txRequest.origin],
        },
        // Recovery proves outside `wallet.sendTx`, so the prove owns its
        // sync: the recovery circuit reads the account's settled init
        // nullifier, which needs a fresh anchor block.
        { sync: true },
      )
      const tx = await provenTx.toTx()
      const txHash = tx.getTxHash()

      updateStatus?.("Submitting recovery transaction...")
      provingProgress.emitStageStart(ProvingStage.Mining)
      await obsidionWallet.node.sendTx(tx)
      await waitForTx(obsidionWallet.node, txHash)
      provingProgress.emitStageComplete(ProvingStage.Mining)

      // 6. Switch to the new auth provider, and refresh the service's cached
      // signer + MSK. The MSK is unchanged (rotation keeps it); createPasskey no
      // longer commits, so commitSecret re-seeds it and swaps cachedProvider to
      // the new signing key.
      updateStatus?.("Updating account...")
      obsidionAccount.setAuthProvider(authProvider)
      await authService.commitSecret({ secretKey, authProvider })

      // 7. Record the rotated credential as a NON-root signer (its PRF does not
      // reproduce the account MSK, so recovery must refuse it). Best-effort: the
      // on-chain recovery already succeeded, and R10's address check fails closed
      // on this credential even without the record. Then update stored creds.
      try {
        await authService.recordRecoveryMetadata({
          credentialId,
          pubkey,
          l2Address: obsidionAccount.getAddress().toString(),
          isMskRoot: false,
        })
      } catch (err) {
        logger.warn("[recoverSigningKey] failed to record rotated credential metadata:", err)
      }
      if (currentAccount) {
        currentAccount.signKeyConfig.webauthnData = { credentialId, pubkey }
        await AccountStorage.get().updateAccount(currentAccount)
      }

      updateStatus?.("Recovery complete!")
      return true
    } catch (error) {
      provingProgress.emitReset()
      logger.error("recoverSigningKey failed:", error)
      updateStatus?.(`Recovery failed: ${error instanceof Error ? error.message : "Unknown error"}`)
      return false
    }
    */
  }

  return {
    showUnlockModal,
    accountExists,
    obsidionAccount,
    setObsidionAccount,
    createAccount,
    getSecretKey,
    recoverSigningKey,
    unlockError,
    retryUnlock,
  }
}
