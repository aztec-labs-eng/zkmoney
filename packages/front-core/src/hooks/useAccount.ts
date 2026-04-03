import { useEffect, useState } from "react"
import { AccountStorage, NetworkStorage } from "src/backend"
import {
  TESTNET_TIMEOUT,
  ObsidionAccount,
  ObsidionWallet,
  AUTH_TYPE,
  AlphaAuthService,
  AlphaAuthProvider,
  buildRecoveryTxRequest,
  ContractService,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import { useAztecContext } from "src/contexts"
import { isDefined } from "src/utils"
import { assert } from "ts-essentials"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { waitForTx } from "@aztec/aztec.js/node"

export type UseAuthenticator = () => {
  showUnlockModal: boolean
  authService: AlphaAuthService | undefined
}

export const useAccount = (useAuthenticator: UseAuthenticator) => {
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [obsidionAccount, setObsidionAccount] = useState<ObsidionAccount | undefined>()
  const [callingGetAccountContract, setCallingGetAccountContract] = useState<boolean>(false)

  const { obsidionWallet } = useAztecContext()
  const { showUnlockModal, authService } = useAuthenticator()

  useEffect(() => {
    const _getAccountContract = async () => {
      const accountExists = (await AccountStorage.get().getTotalAccountLen()) > 0 ? true : false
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
      console.log("callingGetAccountContract is true, returning")
      return
    }

    console.log("getAccountContract...")
    const currentAccount = await AccountStorage.get().getCurrentAccount()

    console.log("currentAccount completeAddress: ", currentAccount?.completeAddress)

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
      console.log("secretKey in getAccountContract: ", secretKey?.toString())
      if (!isDefined(secretKey, "secretKey")) return

      const storedCompleteAddress = currentAccount.completeAddress
        ? await CompleteAddress.fromString(currentAccount.completeAddress)
        : undefined

      const obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        authProvider,
        {
          completeAddress: storedCompleteAddress,
          register: true,
        },
      )
      console.log(
        "obsidionAccount in getAccountContract: ",
        obsidionAccount?.getAddress().toString(),
      )

      return obsidionAccount
    } catch (error) {
      console.error("Failed to get obsidion account: ", error)
      return
    } finally {
      setCallingGetAccountContract(false)
    }
  }

  const switchAccount = async (_index: number): Promise<void> => {
    console.log("switchAccount...")

    const currentIndex = await AccountStorage.get().getCurrentIndex()

    if (currentIndex === undefined || currentIndex === _index) {
      console.log("currentIndex is undefined or the same as _index")
      return
    }

    await AccountStorage.get().setCurrentIndex(_index)
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert(authService, "authService not found")
    assert(obsidionWallet, "obsidionWallet not found")

    authService.clear()

    const newObsidionAccount = await getAccountContract(authService)
    if (!isDefined(newObsidionAccount, "newObsidionAccount")) return
    setObsidionAccount(newObsidionAccount)
  }

  const createAccount = async (
    isImport: boolean,
    _authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    accountName?: string,
  ): Promise<ObsidionAccount> => {
    updateStatus(
      `${isImport ? "Recovering" : "Creating"} passkey...`,
    )

    console.log("createAccount...")
    const latestIndex = await AccountStorage.get().getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    if (!accountName) {
      accountName = latestIndex === 0 ? "Account 1" : "Account " + (latestIndex + 1)
    }

    assert(obsidionWallet, "wallet not found")
    assert(authService, "authService not found")

    let obsidionAccount: ObsidionAccount
    if (isImport) {
      const { authProvider, secretKey, credentialId, pubkey } =
        await authService.recoverPasskey()

      updateStatus(`Creating imported account...`)

      obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        authProvider,
        { register: true },
      )

      await storeAccount(obsidionAccount, accountName, credentialId, pubkey, latestIndex)
      setObsidionAccount(obsidionAccount)
      return obsidionAccount
    } else {
      try {
        const secretKey = Fr.random()
        console.log("secretKey in createSecretKey: ", secretKey.toString())

        const { authProvider, credentialId, pubkey } = await authService.createPasskey(
          secretKey.toString(),
          accountName,
          updateStatus,
        )

        obsidionAccount = await obsidionWallet.createObsidionAccount(
          secretKey,
          authProvider,
          {
            timeout: (await NetworkStorage.get().isProd()) ? TESTNET_TIMEOUT : undefined,
            updateStatus,
          },
        )

        console.log("Account created at:", obsidionAccount.getAddress().toString())

        await storeAccount(obsidionAccount, accountName, credentialId, pubkey, latestIndex)
        setObsidionAccount(obsidionAccount)
        return obsidionAccount
      } catch (error) {
        console.error("Failed to create obsidion account:", error)
        throw error
      }
    }
  }

  const storeAccount = async (
    obsidionAccount: ObsidionAccount,
    accountName: string,
    credentialId: string,
    pubkey: string,
    latestIndex: number,
  ) => {
    console.log("addWebauthnAccount...")
    await AccountStorage.get().addWebauthnAccount(
      accountName,
      obsidionAccount.getCompleteAddress().toString(),
      { credentialId, pubkey },
    )

    await AccountStorage.get().setCurrentIndex(latestIndex)
  }

  const removeAccount = async () => {
    console.log("removeAccount...")
    setObsidionAccount(undefined)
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
  const recoverSigningKey = async (
    updateStatus?: (status: string) => void,
  ): Promise<boolean> => {
    assert(obsidionWallet, "wallet not found")
    assert(authService, "authService not found")
    assert(obsidionAccount, "account not found")

    try {
      // 1. Load master secret key
      updateStatus?.("Loading master secret key...")
      const secretKey = await authService.getSecretKey()
      if (!secretKey) throw new Error("Master secret key not available")

      // 2. Create a new passkey (generates fresh WebAuthn credential)
      updateStatus?.("Creating new passkey...")
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      const accountName = currentAccount?.name ?? "Recovered Account"
      const { authProvider, credentialId, pubkey } = await authService.createPasskey(
        secretKey.toString(),
        accountName,
        updateStatus,
      )

      // 3. Get the new public key for the recovery tx
      const [newPubKeyX, newPubKeyY] = await authProvider.getPubkeys()

      // 4. Build the self-service recovery TxExecutionRequest
      updateStatus?.("Building recovery transaction...")
      const nodeInfo = await obsidionWallet.node.getNodeInfo()
      const minFees = await obsidionWallet.node.getCurrentMinFees()
      const gasSettings = GasSettings.default({ maxFeesPerGas: minFees })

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
      const provenTx = await obsidionWallet.pxe.proveTx(txRequest, [txRequest.origin])
      const tx = await provenTx.toTx()
      const txHash = tx.getTxHash()

      updateStatus?.("Submitting recovery transaction...")
      await obsidionWallet.node.sendTx(tx)
      await waitForTx(obsidionWallet.node, txHash)

      // 6. Switch to the new auth provider
      updateStatus?.("Updating account...")
      obsidionAccount.setAuthProvider(authProvider)

      // 7. Update stored credentials
      if (currentAccount) {
        currentAccount.signKeyConfig.webauthnData = { credentialId, pubkey }
        const currentIndex = await AccountStorage.get().getCurrentIndex()
        if (currentIndex !== undefined) {
          await AccountStorage.get().updateAccount(
            obsidionAccount.getCompleteAddress().toString(),
            currentAccount,
          )
        }
      }

      updateStatus?.("Recovery complete!")
      return true
    } catch (error) {
      console.error("recoverSigningKey failed:", error)
      updateStatus?.(`Recovery failed: ${error instanceof Error ? error.message : "Unknown error"}`)
      return false
    }
  }

  return {
    showUnlockModal,
    accountExists,
    obsidionAccount,
    setObsidionAccount,
    createAccount,
    removeAccount,
    switchAccount,
    getSecretKey,
    recoverSigningKey,
  }
}
