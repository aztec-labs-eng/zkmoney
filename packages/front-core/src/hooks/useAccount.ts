import { useEffect, useState } from "react"
import { AccountStorage, NetworkStorage } from "src/backend"
import {
  TESTNET_TIMEOUT,
  ObsidionAccount,
  ObsidionWallet,
  AUTH_TYPE,
  ObsidionAuthenticatorService,
} from "@obsidion/sdk"
import { useAztecContext } from "src/contexts"
import { isDefined } from "src/utils"
import { assert } from "ts-essentials"
import { BaseAccount } from "@aztec/aztec.js/account"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"

export type UseAuthenticator = () => {
  showUnlockModal: boolean
  authenticatorService: ObsidionAuthenticatorService | undefined
  getAuthenticatorService: (
    authType: AUTH_TYPE,
    obsidionWallet: ObsidionWallet,
    obsidionDeployer?: BaseAccount,
  ) => Promise<ObsidionAuthenticatorService | undefined>
}

export const useAccount = (useAuthenticator: UseAuthenticator) => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [obsidionAccount, setObsidionAccount] = useState<ObsidionAccount | undefined>()
  const [callingGetAccountContract, setCallingGetAccountContract] = useState<boolean>(false)

  // hooks
  const { obsidionWallet } = useAztecContext()
  const { showUnlockModal, authenticatorService, getAuthenticatorService } = useAuthenticator()

  useEffect(() => {
    const _getAccountContract = async () => {
      const accountExists = (await AccountStorage.get().getTotalAccountLen()) > 0 ? true : false
      setAccountExists(accountExists)

      if (
        obsidionWallet &&
        authenticatorService &&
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
  }, [obsidionWallet, obsidionAccount, showUnlockModal, authenticatorService])

  const getAccountContract = async (authService?: ObsidionAuthenticatorService) => {
    setCallingGetAccountContract(true)

    if (callingGetAccountContract) {
      console.log("callingGetAccountContract is true, returning")
      return
    }

    console.log("getAccountContract...")
    const currentAccount = await AccountStorage.get().getCurrentAccount()

    console.log("currentAccount completeAddress: ", currentAccount?.completeAddress)

    authService = authService || authenticatorService

    if (
      !isDefined(currentAccount, "currentAccount") ||
      !isDefined(obsidionWallet, "obsidionWallet") ||
      !isDefined(authService, "authenticatorService")
    ) {
      return
    }

    const authenticator = await authService.getAuthenticator()
    if (!isDefined(authenticator, "authenticator not found")) return

    if (authenticator.getAuthType() !== currentAccount.signKeyConfig.type) {
      console.log("authenticator authType does not match currentAccount authType")
      return
    }

    try {
      const secretKey = await authService.getSecretKey()
      console.log("secretKey in getAccountContract: ", secretKey?.toString())
      if (!isDefined(secretKey, "secretKey")) return

      // Pass the stored completeAddress so we don't re-derive the address from the
      // current artifact (which may have changed since the account was created)
      const storedCompleteAddress = currentAccount.completeAddress
        ? await CompleteAddress.fromString(currentAccount.completeAddress)
        : undefined

      const obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        authenticator,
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

    // this change should come first. otherwise, the secret key will be different in the following processes
    await AccountStorage.get().setCurrentIndex(_index)
    // Add a small delay to ensure storage is updated
    await new Promise((resolve) => setTimeout(resolve, 100))

    const currentAccount = await AccountStorage.get().getCurrentAccount()
    console.log("currentAccount in switchAccount: ", currentAccount?.name)

    assert(currentAccount, "currentAccount not found")
    assert(obsidionWallet, "obsidionWallet not found")

    const authenticatorService = await getAuthenticatorService(
      currentAccount.signKeyConfig.type,
      obsidionWallet,
    )

    if (!isDefined(authenticatorService, "authenticatorService")) return

    authenticatorService.clearAuthenticator()

    const newObsidionAccount = await getAccountContract(authenticatorService)
    if (!isDefined(newObsidionAccount, "newObsidionAccount")) return
    setObsidionAccount(newObsidionAccount)
  }

  const createAccount = async (
    isImport: boolean,
    authType: AUTH_TYPE,
    updateStatus: (status: string) => void,
    accountName?: string,
  ): Promise<ObsidionAccount> => {
    updateStatus(
      `${isImport ? "Recovering" : "Creating"} ${
        authType === AUTH_TYPE.DEV ? "signer" : "passkey"
      }...`,
    )

    console.log("createAccount...")
    const latestIndex = await AccountStorage.get().getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    if (!accountName) {
      accountName = latestIndex === 0 ? "Account 1" : "Account " + (latestIndex + 1)
    }

    assert(obsidionWallet, "wallet not found")
    const authenticatorService = await getAuthenticatorService(authType, obsidionWallet)
    assert(authenticatorService, "authenticatorService not found")

    let obsidionAccount: ObsidionAccount
    if (isImport) {
      const recoveredAuthenticator = await authenticatorService.recoverAuthenticator()
      assert(recoveredAuthenticator?.secretkey, "recoveredAuthenticator failed")
      const secretKey = Fr.fromString(recoveredAuthenticator.secretkey)

      updateStatus(`Creating imported account...`)

      const obsidionAuthenticator = await authenticatorService.getAuthenticator()
      assert(obsidionAuthenticator, "obsidionAuthenticator not found")

      obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
        secretKey,
        obsidionAuthenticator,
        {
          register: true,
        },
      )

      await storeAccount(obsidionAccount, accountName, authType, latestIndex)
      setObsidionAccount(obsidionAccount)
      return obsidionAccount
    } else {
      try {
        const secretKey = Fr.random()
        console.log("secretKey in createSecretKey: ", secretKey.toString())

        const obsidionAuthenticator = await (authenticatorService as any).createAuthenticator(
          secretKey.toString(),
          accountName,
          updateStatus,
        )

        assert(obsidionAuthenticator, "obsidionAuthenticator not found")

        obsidionAccount = await obsidionWallet.createObsidionAccount(
          secretKey,
          obsidionAuthenticator,
          {
            timeout: (await NetworkStorage.get().isProd()) ? TESTNET_TIMEOUT : undefined,
          },
        )

        console.log("Account created at:", obsidionAccount.getAddress().toString())

        // Now, create and set up the account
        await storeAccount(obsidionAccount, accountName, authType, latestIndex)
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
    authType: AUTH_TYPE,
    latestIndex: number,
  ) => {
    const authKey = obsidionAccount.getAuthenticator().getAuthKey()
    console.log("authKey in createAccount: ", authKey)
    console.log("authType in createAccount: ", authType)

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      console.log("addWebauthnAccount...")
      await AccountStorage.get().addWebauthnAccount(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        {
          credentialId: authKey.credentialId,
          pubkey: authKey.publicKey.toString("hex"),
        },
      )
    } else if (authType === AUTH_TYPE.DEV) {
      console.log("addDevAccount...")

      await AccountStorage.get().addDevAccount(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        authKey.toString(),
      )
    } else if (authType === AUTH_TYPE.ECDSA_R256) {
      console.log("addEcdsaR256Account...")
      await AccountStorage.get().addEcdsaR256Account(
        accountName,
        obsidionAccount.getCompleteAddress().toString(),
        {
          publicKeyX: authKey.publicKeyX,
          publicKeyY: authKey.publicKeyY,
        },
      )
    }

    // Set the current index to the new account
    await AccountStorage.get().setCurrentIndex(latestIndex)
  }

  const removeAccount = async () => {
    console.log("removeAccount...")
    setObsidionAccount(undefined)

    // TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
  }

  return {
    showUnlockModal,
    accountExists,
    obsidionAccount,
    setObsidionAccount,
    createAccount,
    removeAccount,
    switchAccount,
  }
}
