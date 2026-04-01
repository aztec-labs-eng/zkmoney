import { useEffect, useState } from "react"
import { AccountStorage, NetworkStorage } from "src/backend"
import {
  TESTNET_TIMEOUT,
  ObsidionAccount,
  ObsidionWallet,
  AUTH_TYPE,
  AlphaAuthService,
  AlphaAuthProvider,
} from "@obsidion/sdk"
import { useAztecContext } from "src/contexts"
import { isDefined } from "src/utils"
import { assert } from "ts-essentials"
import { CompleteAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"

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

  return {
    showUnlockModal,
    accountExists,
    obsidionAccount,
    setObsidionAccount,
    createAccount,
    removeAccount,
    switchAccount,
    getSecretKey,
  }
}
