import { useEffect, useRef, useState } from "react"
import { Fr } from "@aztec/aztec.js"
import {
  AccountStorage,
  SIGN_KEY_TYPE,
  deployAndGetKernelAccountWallet,
  TransactionService,
  KernelAccountWalletWithKey,
  getKernelAccountWalletWithKey,
  computeAztecAddress,
} from "src/backend"
import { usePXEContext } from "src/contexts"
import { useWebAuthn } from "./index"
import { ACCOUNT_ADDRESS_SALT } from "src/utils/constants"
import {
  Message,
  MESSAGE_TYPES,
  MessageSecretKey,
  MessageSecretKeyAndWebAuthnData,
  useBroadCastChannel,
} from "./useBroadCastChannel"

export const useAccount = () => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(undefined)
  const [pendingMasterSecretKey, setPendingMasterSecretKey] = useState<Fr | undefined>(undefined)

  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()

  // services
  const accountStorageRef = useRef<AccountStorage>(new AccountStorage())
  const accountStorage = accountStorageRef.current
  const [transactionService, setTransactionService] = useState<TransactionService | null>(null)

  // hooks
  const { pxe } = usePXEContext()
  const {
    showWebAuthnModal,
    webAuthnService,
    webAuthnAuthenticator,
    initiWebAuthnService,
    createWebAuthn,
    recoverWebAuthn,
  } = useWebAuthn(accountStorage)
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()

  console.log("masterSecretKey in useAccount: ", masterSecretKey?.toString())
  console.log("kernelAccount in useAccount: ", kernelAccount?.getAddress().toString())

  useEffect(() => {
    const initializeAccountTransactionService = () => {
      if (!accountStorage) return
      const _accountTransactionService = new TransactionService(accountStorage)
      setTransactionService(_accountTransactionService)
    }

    initializeAccountTransactionService()
  }, [accountStorage])

  useEffect(() => {
    if (accountStorage) {
      updateKernelAccount()
    }
  }, [accountStorage, masterSecretKey, webAuthnService, pxe])

  // keep calling updateKernelAccount when kernelAccount is undefined and accountExists is true
  useEffect(() => {
    const intervalId = setInterval(() => {
      const _updateKernelAccount = async () => {
        if (kernelAccount === undefined && accountExists && accountStorage) {
          console.log("Attempting to initialize account...")
          await updateKernelAccount()
        }
      }
      _updateKernelAccount()
    }, 5000)

    return () => clearInterval(intervalId)
  }, [kernelAccount, accountExists, accountStorage, masterSecretKey, webAuthnService])

  //// Internal functions ////

  const updateKernelAccount = async () => {
    console.log("updateKernelAccount...")
    console.log("[updateKernelAccount] masterSecretKey: ", masterSecretKey?.toString())

    const totalAccountLen = accountStorage.getTotalAccountLen()

    if (masterSecretKey) {
      console.log("loading kernelAccount...")
      const kernelAccount = await getAccountContract(masterSecretKey)
      console.log("kernelAccount: ", kernelAccount?.getAddress().toString())
      setKernelAccount(kernelAccount)
      setAccountExists(true)
    } else {
      if (totalAccountLen === 0) {
        setAccountExists(false)
      } else {
        setAccountExists(true)
        await recoverSecretKey()
      }
    }
  }

  const getAccountContract = async (secretKey: Fr) => {
    console.log("getAccountContract...")
    console.log("secretKey in getAccountContract: ", secretKey.toString())
    const currentAccount = accountStorage.getCurrentAccount()
    if (!currentAccount) {
      console.error("currentAccount not found")
      return
    }

    if (!pxe) {
      console.error("pxe not found")
      return
    }

    let authenticator
    let _webAuthnService
    if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
      if (!webAuthnService) {
        console.error("webAuthnService not found")
        const service = await initiWebAuthnService()
        if (service) {
          _webAuthnService = service
        } else {
          console.error("Failed to initialize WebAuthnService")
          return
        }
      } else {
        _webAuthnService = webAuthnService
      }
      authenticator = await _webAuthnService.getWebAuthnAuthenticator()
      console.log("authenticator in getAccountContract: ", authenticator)
    } else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.MULTISIG) {
      // NOT SUPPORTED YET
    }

    if (!authenticator) throw new Error("Invalid account type")

    try {
      const kernelAccount = await getKernelAccountWalletWithKey(
        pxe,
        secretKey,
        authenticator,
        ACCOUNT_ADDRESS_SALT,
      )
      console.log(
        "kernelAccount in getKernelAccountWalletWithKey: ",
        kernelAccount?.getAddress().toString(),
      )

      // TODO: don't remove this as it's gonna be necessary in prod.
      const compAddress = kernelAccount?.getCompleteAddress().toString()
      if (compAddress !== currentAccount.address) {
        console.error("Address mismatch")
        throw new Error("Address mismatch")
      }

      return kernelAccount
    } catch (error) {
      console.error("Failed to get kernel account: ", error)
      return
    }
  }

  //// External functions ////
  const createSecretKey = async (isImport: boolean) => {
    const latestIndex = accountStorage.getTotalAccountLen()
    console.log("latestIndex in createSecretKey: ", latestIndex)

    let secretKey
    if (isImport) {
      // TODO: with EBS, pass index and get credential id to recover.
      secretKey = await recoverWebAuthn(true)
      // TODO: here, we can check if the pubkey recovered in recoverWebAuthn is
      // the same as the one stored in the account contract and throw an error if not
      // by calling view method in webauthn module contract with the secret key.
      // so that user don't import the wrong account.
    } else {
      secretKey = Fr.random()
      if (!pxe) {
        console.error("pxe not found")
        throw new Error("pxe not found")
      }
      const address = await computeAztecAddress(pxe, secretKey, ACCOUNT_ADDRESS_SALT)
      const first2Bytes = address.toString().slice(0, 6)
      await createWebAuthn(secretKey.toString(), first2Bytes)
    }

    if (!secretKey) {
      console.error("secretKey not found")
      throw new Error("secretKey not found")
    }

    setPendingMasterSecretKey(secretKey)
  }

  // TODO: should allow for using dif	f web3auth cred for new accs
  const createAccount = async (isImport: boolean) => {
    console.log("createAccount...")
    const latestIndex = accountStorage.getTotalAccountLen()
    console.log("latestIndex in createAccount: ", latestIndex)

    let accountName
    if (latestIndex === 0) {
      accountName = "Account 1"
    } else {
      accountName = "Account " + (latestIndex + 1)
    }

    if (!pxe) {
      console.error("pxe not found")
      throw new Error("pxe not found")
    }

    if (!pendingMasterSecretKey) {
      console.error("pendingMasterSecretKey not found")
      throw new Error("pendingMasterSecretKey not found")
    }

    if (!webAuthnAuthenticator) {
      console.error("Failed to create WebAuthn authenticator")
      throw new Error("Failed to create WebAuthn authenticator")
    }

    let kernelAccount
    if (isImport) {
      kernelAccount = await getKernelAccountWalletWithKey(
        pxe,
        pendingMasterSecretKey,
        webAuthnAuthenticator,
        ACCOUNT_ADDRESS_SALT, // TODO: use secret key as salt?
      )
    } else {
      kernelAccount = await deployAndGetKernelAccountWallet(
        pxe,
        pendingMasterSecretKey,
        webAuthnAuthenticator,
        ACCOUNT_ADDRESS_SALT, // TODO: use secret key as salt?
      )
    }

    console.log("kernelAccount in createAccount: ", kernelAccount?.getAddress().toString())

    if (kernelAccount) {
      accountStorage.addAccount({
        name: accountName,
        address: kernelAccount.getCompleteAddress().toString(),
        signKeyConfig: {
          type: SIGN_KEY_TYPE.WEB_AUTHN,
          webauthnData: {
            credentialId: webAuthnAuthenticator.getCredentialId(),
            pubkey: webAuthnAuthenticator.getPubkey().toString("hex"),
          },
          ecdsaKey: "",
          schnorrKey: "",
        },
        tokens: [],
        transactions: [],
      })

      accountStorage.setCurrentIndex(latestIndex)

      setMasterSecretKey(pendingMasterSecretKey)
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

    const currentIndex = accountStorage.getCurrentIndex()
    console.log("currentIndex in switchAccount: ", currentIndex)

    if (currentIndex === _index) {
      return kernelAccount ? kernelAccount : undefined
    } else if (currentIndex === null) {
      console.error("currentIndex not found")
      return
    }

    // this change should come first. otherwise, the secret key will be different in the following processes
    accountStorage.setCurrentIndex(_index)

    const webAuthnData = accountStorage.getWebAuthnDataForCurrentAccount()
    if (!webAuthnData) return
    const masterSecretKey = await recoverWebAuthn(false, webAuthnData.credentialId)

    if (!masterSecretKey) {
      console.log("masterSecretKey not found")
      return
    }
    console.log("masterSecretKey in switchAccount: ", masterSecretKey?.toString())

    if (!masterSecretKey) return
    setMasterSecretKey(masterSecretKey) // necessary?

    const newAccount = await getAccountContract(masterSecretKey)
    console.log("newAccount in switchAccount: ", newAccount?.getAddress().toString())
    console.log("newAccount in switchAccount: ", newAccount)

    setKernelAccount(newAccount)
  }

  //// Internal functions ////

  // Set master secret key and update kernelAccount storage
  // Actual recovery happens in the updateKernelAccount function in the useEffect
  const recoverSecretKey = async () => {
    console.log("recoverSecretKey...")

    let masterSecretKey
    if (!masterSecretKey) {
      // if secret key is not found in account storage, try to recover it from webauthn
      const webAuthnData = accountStorage.getWebAuthnDataForCurrentAccount()
      if (webAuthnData) {
        masterSecretKey = await recoverWebAuthn(false, webAuthnData.credentialId)
      }
    }

    if (masterSecretKey) {
      setMasterSecretKey(masterSecretKey)
    }
  }

  // When popup newly creates an account, this event listener is triggered
  // and reloads the account storage in the original page

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in useAccount: ", event)
      // const isValid = await validateEvent(event)
      // if (!isValid) {
      //   console.warn("Invalid message event in useAccount")
      //   return
      // }

      const message: Message = event.data
      console.log("message in useAccount: ", message)

      // Handle specific message types
      switch (message.type) {
        case MESSAGE_TYPES.FETCH_KEY_RES_POPUP:
          const payload = message.payload
          console.log("message.payload in useAccount: ", payload)
          if (payload && payload.secretKey !== "" && accountExists === false) {
            try {
              await accountStorage.reloadAccountStorage()
              setMasterSecretKey(Fr.fromString(payload.secretKey))
            } catch (error) {
              console.error("Error handling LOAD_REQ_FROM_POPUP:", error)
            }
          } else {
            console.warn("secret key is invalid or accountExists is true", payload, accountExists)
          }
          break

        case MESSAGE_TYPES.FETCH_KEY_REQ_POPUP:
          console.log("Received FETCH_KEY_REQ_POPUP request")
          if (masterSecretKey) {
            sendMessage({
              from: "main",
              type: MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: { secretKey: masterSecretKey.toString() } as MessageSecretKey,
            } as Message)
            console.log("Sent FETCH_KEY_RES_POPUP with masterSecretKey")
          } else {
            console.warn("masterSecretKey is undefined")
            sendMessage({
              from: "main",
              type: MESSAGE_TYPES.FETCH_KEY_RES_POPUP,
              payload: null,
            } as Message)
          }
          break
        case MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME:
          console.log("Received FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_REQ_IFRAME request")
          const webAuthnData = accountStorage.getWebAuthnDataForCurrentAccount()
          console.log("webAuthnData in useAccount: ", webAuthnData)
          if (masterSecretKey && webAuthnData) {
            sendMessage({
              from: "main",
              type: MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME,
              payload: {
                secretKey: masterSecretKey.toString(),
                webauthnData: webAuthnData,
              } as MessageSecretKeyAndWebAuthnData,
            } as Message)
            console.log("Sent FETCH_KEY_RES_POPUP with masterSecretKey")
          } else {
            console.warn("either masterSecretKey or webauthnData is undefined")
            // sendMessage({
            //   from: "main",
            //   type: MESSAGE_TYPES.FETCH_KEY_AND_WEBAUTHN_CREDENTIAL_RES_IFRAME,
            //   payload: null,
            // } as Message)
          }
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
  }, [accountExists, masterSecretKey, accountStorage])

  return {
    showWebAuthnModal,
    masterSecretKey,
    accountExists,
    kernelAccount,
    accountStorage,
    transactionService,
    createAccount,
    removeAccount,
    switchAccount,
    recoverSecretKey,
    createSecretKey,
  }
}
