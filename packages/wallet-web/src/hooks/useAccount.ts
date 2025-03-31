import { useEffect, useState, useRef } from "react"
import { AztecAddress, CompleteAddress, Fr, PXE } from "@aztec/aztec.js"
import {
  AccountStorage,
  createKernelAccountWallet,
  KernelAccountWalletWithKey,
  getKernelAccountWallet,
  AddressStorage,
  NetworkStorage,
  precomputeAccountAddress,
} from "src/backend"
import { getKernelAccountWalletFromInstance } from "@obsidion/kernel"
import { useNetworkContext } from "src/contexts"
import {
  useAuthenticator,
  useWC,
  POPUP_MESSAGE_TYPES,
  PopupMessageSecretKey,
  useBroadCastChannel,
  useEmail,
} from "./index"
import { getTestAccount, isDefined, ACCOUNT_ADDRESS_SALT, getPaymentOptions } from "src/utils"
import { EmailParams, SIGN_KEY_TYPE } from "src/types"
import { assert } from "ts-essentials"
import { PXEService } from "@aztec/pxe/client/lazy"

export const useAccount = () => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(undefined)
  const [pendingMasterSecretKey, setPendingMasterSecretKey] = useState<Fr | undefined>(undefined)
  const [pendingSignKeyType, setPendingSignKeyType] = useState<SIGN_KEY_TYPE | 0>(0)
  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()

  // hooks
  const { pxe } = useNetworkContext()
  const { showUnlockModal, authenticatorService, getAuthenticatorService } = useAuthenticator()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const { wcService, reloadWC } = useWC(kernelAccount)
  const { emailRegistryService } = useEmail()

  const pendingSecretKeyRef = useRef<string | null>(null)
  const authenticatorServiceRef = useRef<any>(null)
  const pendingSignKeyTypeRef = useRef<SIGN_KEY_TYPE | 0>(0)

  useEffect(() => {
    loadAccountOrKey()
  }, [pxe, masterSecretKey, authenticatorService])

  // keep calling loadKernelAccountOrKey when kernelAccount is undefined and accountExists is true
  useEffect(() => {
    const intervalId = setInterval(() => {
      const _updateKernelAccount = async () => {
        if (kernelAccount === undefined && accountExists && !showUnlockModal) {
          console.log("Attempting to initialize account...")
          await loadAccountOrKey()
        }
      }
      _updateKernelAccount()
    }, 5000)

    return () => clearInterval(intervalId)
  }, [pxe, kernelAccount, accountExists, masterSecretKey, authenticatorService, showUnlockModal])

  const loadAccountOrKey = async () => {
    console.log("updateKernelAccount...")
    console.log("[updateKernelAccount] masterSecretKey: ", masterSecretKey?.toString())

    if (masterSecretKey && pxe) {
      console.log("loading kernelAccount...")
      const kernelAccount = await getAccountContract(masterSecretKey, pxe as unknown as PXEService)
      if (!isDefined(kernelAccount, "kernelAccount")) return

      console.log("kernelAccount: ", kernelAccount.getAddress().toString())

      setKernelAccount(kernelAccount)
      setAccountExists(true)
    } else {
      const totalAccountLen = AccountStorage.getTotalAccountLen()
      if (totalAccountLen === 0) {
        setAccountExists(false)
      } else {
        setAccountExists(true)

        // if key is not found, try to recover it from authenticator service
        if (!isDefined(authenticatorService, "authenticatorService")) return
        const secretKey = await authenticatorService.getSecretKey()
        if (!isDefined(secretKey, "secretKey")) return
        setMasterSecretKey(secretKey)
      }
    }
  }

  const getAccountContract = async (secretKey: Fr, pxe: PXEService) => {
    console.log("getAccountContract...")
    console.log("secretKey in getAccountContract: ", secretKey.toString())
    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in getAccountContract: ", currentAccount)
    if (!isDefined(currentAccount, "currentAccount") || !isDefined(pxe, "pxe")) {
      return
    }
    const completeAddress = await CompleteAddress.fromString(currentAccount.completeAddress)
    console.log("completeAddress in getAccountContract: ", completeAddress)

    const contractMetadata = await pxe.getContractMetadata(completeAddress.address)
    console.log("contractMetadata in getAccountContract: ", contractMetadata)

    // Get the instance from contract metadata
    if (!contractMetadata.contractInstance) {
      console.error("Contract instance not found in metadata")
      return
    }
    const instance = contractMetadata.contractInstance
    console.log("instance in getAccountContract: ", instance)

    if (!isDefined(authenticatorService, "authenticatorService")) return
    const authenticator = await authenticatorService.getAuthenticator()

    if (!isDefined(authenticator, "authenticator not found")) return
    console.log("authenticator getAuthType in getAccountContract: ", authenticator?.getAuthType())
    console.log(
      "authenticator getAddress in getAccountContract: ",
      authenticator?.getAddress().toString(),
    )

    console.log("secretKey in getAccountContract: ", secretKey.toString())

    try {
      let kernelAccount
        kernelAccount = await getKernelAccountWalletFromInstance(
          pxe,
          secretKey,
          completeAddress,
          authenticator,
          instance
        )
        // Verify the addresses match
       const compAddress = kernelAccount?.getCompleteAddress().toString()
      if (compAddress !== currentAccount.completeAddress) {
        console.log(
          "Address mismatch. Skipping kernelAccount update.",
          "compAddress: ",
          compAddress.slice(0, 8),
          "currentAccount.completeAddress: ",
          currentAccount.completeAddress.slice(0, 8),
        )
        kernelAccount = getKernelAccountWallet(
          pxe,
          secretKey,
          authenticator,
          ACCOUNT_ADDRESS_SALT,
        )
      }

      return kernelAccount
    } catch (error) {
      console.error("Failed to get kernel account: ", error)
      return
    }
  }


  //// External functions ////
  const createSecretKey = async (signKeyType: SIGN_KEY_TYPE, isImport: boolean, emailParams?: EmailParams) => {
    const latestIndex = AccountStorage.getTotalAccountLen()
    console.log("latestIndex in createSecretKey: ", latestIndex)

    assert(pxe, "pxe not found")

    // type for not-yet-created account. so u should pass the type
    // instead of using the current account's type
    const authenticatorService = await getAuthenticatorService(signKeyType, pxe)
    assert(authenticatorService, "authenticatorService not found")
    console.log("authenticatorService in createSecretKey: ", authenticatorService)

    let secretKey
    let kernelAuthenticator
    if (isImport) {
      const recoveredAuthenticator = await authenticatorService.recoverAuthenticator()
      assert(recoveredAuthenticator?.secretkey, "recoveredAuthenticator failed")
      secretKey = Fr.fromString(recoveredAuthenticator.secretkey)
      kernelAuthenticator = recoveredAuthenticator.authenticator
    } else {
      secretKey = Fr.random()
      console.log("secretKey in createSecretKey: ", secretKey.toString())
      
      // Include email registry address and jwtInput in authenticator creation
      // This will make the authenticator aware that email will be used later
      if (emailParams) {
        console.log("Creating authenticator with email support")
        console.log("Email registry address:", emailParams.emailRegistryAddr.toString())
        kernelAuthenticator = await authenticatorService.createAuthenticator(
          latestIndex.toString(),
          secretKey.toString(),
          emailParams,
        )
      } else {
        console.log("Creating standard authenticator")
        kernelAuthenticator = await authenticatorService.createAuthenticator(
          latestIndex.toString(),
          secretKey.toString(),
        )
      }
    }

    // Store the authenticator in the ref
    authenticatorServiceRef.current = authenticatorService
    assert(kernelAuthenticator, "kernelAuthenticator not found")
    setPendingMasterSecretKey(secretKey)
    setPendingSignKeyType(signKeyType)
    pendingSecretKeyRef.current = secretKey.toString()
    pendingSignKeyTypeRef.current = signKeyType

    if (!isDefined(pxe, "pxe")) return

    const precomputedAddress = await precomputeAccountAddress(
      pxe,
      secretKey,
      kernelAuthenticator,
      ACCOUNT_ADDRESS_SALT,
    )

    return precomputedAddress.toString()
  }

  const createAccount = async (
    isImport: boolean, 
    emailParams?: EmailParams,
  ) => {
    console.log("createAccount...")
    const latestIndex = AccountStorage.getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    let accountName
    if (latestIndex === 0) {
      accountName = "Account 1"
    } else {
      accountName = "Account " + (latestIndex + 1)
    }

    assert(pxe, "pxe not found")
    const secretKey = pendingSecretKeyRef.current
    assert(secretKey, "pendingMasterSecretKey not found")
    const authenticatorService = authenticatorServiceRef.current
    assert(authenticatorService, "authenticatorService not found")

    const kernelAuthenticator = await authenticatorService.getAuthenticator()
    assert(kernelAuthenticator, "kernelAuthenticator not found")

    let kernelAccount
    if (isImport) {
      kernelAccount = await getKernelAccountWallet(
        pxe,
        Fr.fromString(secretKey),
        kernelAuthenticator,
        ACCOUNT_ADDRESS_SALT, // TODO: use secret key as salt?
      )
    } else {
      try {
        const deployer = await getTestAccount(pxe)
        const fpcAddress = await AddressStorage.getFpcAddress()
        const isProd = NetworkStorage.isProd()
        
        // Log email registry info to help debug
        if (emailParams) {
          console.log("Creating account with email registry integration")
          console.log("Email registry address:", emailParams.emailRegistryAddr.toString())
        }
    
        kernelAccount = await createKernelAccountWallet(
          pxe,
          Fr.fromString(secretKey),
          kernelAuthenticator,
          deployer,
          emailParams,
          ACCOUNT_ADDRESS_SALT,
          fpcAddress ? { fpcAddress: fpcAddress } : undefined,
          isProd,
        )
        
        console.log("Account created at:", kernelAccount.getAddress().toString());
      } catch (error) {
        console.error("Failed to create kernel account:", error)
        throw error
      }
    }

    console.log("kernelAccount in createAccount: ", kernelAccount?.getAddress().toString())

    if (kernelAccount) {
      const authKey = kernelAuthenticator.getAuthKey()
      console.log("authKey in createAccount: ", authKey)
      const signKeyType = pendingSignKeyTypeRef.current;
      console.log("signingkeytype in createAccount: ", signKeyType, "pendingSignKeyType: ", pendingSignKeyType)
      
      if (signKeyType === SIGN_KEY_TYPE.WEB_AUTHN || pendingSignKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
        console.log("addWebauthnAccount...")
        AccountStorage.addWebauthnAccount(
          accountName,
          kernelAccount.getCompleteAddress().toString(),
          {
            credentialId: authKey.credentialId,
            pubkey: authKey.publicKey.toString("hex"),
          },
        )
      } else if (signKeyType === SIGN_KEY_TYPE.DEV || pendingSignKeyType === SIGN_KEY_TYPE.DEV) {
        console.log("addDevAccount...")
        // NOT SUPPORTED YET
        AccountStorage.addDevAccount(
          accountName,
          kernelAccount.getCompleteAddress().toString(),
          secretKey,
        )
      }

      AccountStorage.setCurrentIndex(latestIndex)

      setMasterSecretKey(Fr.fromString(secretKey))
      setKernelAccount(kernelAccount)

      return kernelAccount.getAddress().toString()
    }
  }

  const removeAccount = async () => {
    console.log("removeAccount...")
    setKernelAccount(undefined)

    // TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
  }

  const switchAccount = async (_index: number): Promise<KernelAccountWalletWithKey | undefined> => {
    console.log("switchAccount...")
    console.log("_index in switchAccount: ", _index)

    const currentIndex = AccountStorage.getCurrentIndex()
    console.log("currentIndex in switchAccount: ", currentIndex)

    if (currentIndex === _index) {
      return kernelAccount ? kernelAccount : undefined
    } else if (currentIndex === null) {
      console.error("currentIndex not found")
      return
    }

    // this change should come first. otherwise, the secret key will be different in the following processes
    AccountStorage.setCurrentIndex(_index)
    // Add a small delay to ensure storage is updated
    await new Promise((resolve) => setTimeout(resolve, 100))

    const currentAccount = AccountStorage.getCurrentAccount()
    console.log("currentAccount in switchAccount: ", currentAccount?.name)
    assert(currentAccount, "currentAccount not found")

    assert(pxe, "pxe not found")
    const authenticatorService = await getAuthenticatorService(
      currentAccount.signKeyConfig.type,
      pxe,
    )

    if (!isDefined(authenticatorService, "authenticatorService")) return

    authenticatorService.clearAuthenticator()
    const masterSecretKey = await authenticatorService.getSecretKey()
    console.log("masterSecretKey in switchAccount: ", masterSecretKey?.toString())

    if (!isDefined(masterSecretKey, "masterSecretKey")) return

    setMasterSecretKey(masterSecretKey) // necessary?
  }

  // When popup newly creates an account, this event listener is triggered
  // and reloads the account storage in the original page
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in useAccount: ", event)
      const isValid = await validateEvent(event)
      if (!isValid) {
        console.warn("Invalid message event in useAccount")
        return
      }

      const message: PopupMessageSecretKey = event.data
      console.log("message in useAccount: ", message)

      // Handle specific message types
      switch (message.type) {
        case POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
          const payload = message.payload
          console.log("message.payload in useAccount: ", payload)
          if (payload && payload.secretKey !== "" && accountExists === false) {
            try {
              AccountStorage.refreshAccounts()
              setMasterSecretKey(Fr.fromString(payload.secretKey))
            } catch (error) {
              console.error("Error handling LOAD_REQ_FROM_POPUP:", error)
            }
          } else {
            console.warn("secret key is invalid or accountExists is true", payload, accountExists)
          }
          break

        case POPUP_MESSAGE_TYPES.FETCH_KEY_REQ_POPUP:
          console.log("Received FETCH_KEY_REQ_POPUP request")
          if (masterSecretKey) {
            sendMessage({
              from: "original",
              type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: { secretKey: masterSecretKey.toString() },
            } as PopupMessageSecretKey)
            console.log("Sent FETCH_KEY_RES_POPUP with masterSecretKey")
          } else {
            console.warn("masterSecretKey is undefined")
            sendMessage({
              from: "original",
              type: POPUP_MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: null,
            } as PopupMessageSecretKey)
          }
          break
        case POPUP_MESSAGE_TYPES.WC_LOAD_REQ:
          if (!isDefined(kernelAccount, "kernelAccount")) return
          if (!isDefined(pxe, "pxe")) return
          // TODO: check if connected acc is this kernelAccount
          await reloadWC(pxe as unknown as PXEService, kernelAccount)
          break
        // Handle other message types if necessary
        default:
          console.warn("Unhandled message type in BroadcastChannel:", message.type)
      }
    }
    channelRef.current?.addEventListener("message", handleMessage)

    // Cleanup function to remove the event listener
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [accountExists, masterSecretKey, kernelAccount, pxe])

  return {
    showUnlockModal,
    masterSecretKey,
    accountExists,
    kernelAccount,
    createAccount,
    removeAccount,
    switchAccount,
    createSecretKey,
  }
}