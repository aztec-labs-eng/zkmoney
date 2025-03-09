import { useEffect, useState } from "react"
import { Fr } from "@aztec/aztec.js"
import {
  AccountStorage,
  createKernelAccountWallet,
  KernelAccountWalletWithKey,
  getKernelAccountWallet,
  AddressStorage,
  NetworkStorage,
} from "src/backend"
import { useNetworkContext } from "src/contexts"
import { useWebAuthn } from "./index"
import { ACCOUNT_ADDRESS_SALT } from "src/utils/constants"
import {
  POPUP_MESSAGE_TYPES,
  PopupMessageSecretKey,
  useBroadCastChannel,
} from "./useBroadCastChannel"
import { getTestAccounts, isDefined } from "src/utils"
import { SIGN_KEY_TYPE } from "src/types"
import { assert } from "ts-essentials"
import { useWC } from "./useWC"
import { sendEmptyTxs } from "@obsidion/kernel/dist/src/kernel/utils"

export const useAccount = () => {
  // states
  const [accountExists, setAccountExists] = useState<boolean | undefined>(undefined)
  const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(undefined)
  const [pendingMasterSecretKey, setPendingMasterSecretKey] = useState<Fr | undefined>(undefined)
  const [kernelAccount, setKernelAccount] = useState<KernelAccountWalletWithKey | undefined>()

  // hooks
  const { pxe } = useNetworkContext()
  const {
    showWebAuthnModal,
    webAuthnService,
    webAuthnAuthenticator,
    initiWebAuthnService,
    createWebAuthn,
    recoverWebAuthn,
  } = useWebAuthn()
  const { channelRef, sendMessage, validateEvent } = useBroadCastChannel()
  const { wcService, reloadWC } = useWC(kernelAccount)

  console.log("wcService in useAccount: ", wcService)

  console.log("masterSecretKey in useAccount: ", masterSecretKey?.toString())
  console.log("kernelAccount in useAccount: ", kernelAccount?.getAddress().toString())

  useEffect(() => {
    updateKernelAccount()
  }, [masterSecretKey, webAuthnService, pxe])

  // keep calling updateKernelAccount when kernelAccount is undefined and accountExists is true
  useEffect(() => {
    const intervalId = setInterval(() => {
      const _updateKernelAccount = async () => {
        if (kernelAccount === undefined && accountExists) {
          console.log("Attempting to initialize account...")
          await updateKernelAccount()
        }
      }
      _updateKernelAccount()
    }, 5000)

    return () => clearInterval(intervalId)
  }, [kernelAccount, accountExists, masterSecretKey, webAuthnService, pxe])

  const updateKernelAccount = async () => {
    console.log("updateKernelAccount...")
    console.log("[updateKernelAccount] masterSecretKey: ", masterSecretKey?.toString())

    const totalAccountLen = AccountStorage.getTotalAccountLen()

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
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!isDefined(currentAccount, "currentAccount") || !isDefined(pxe, "pxe")) {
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

    assert(authenticator, "authenticator not found")

    console.log("secretKey in getAccountContract: ", secretKey)

    try {
      const kernelAccount = await getKernelAccountWallet(
        pxe,
        secretKey,
        authenticator,
        ACCOUNT_ADDRESS_SALT,
      )
      console.log(
        "kernelAccount in getKernelAccountWallet: ",
        kernelAccount?.getAddress().toString(),
      )

      // TODO: don't remove this as it's gonna be necessary in prod.
      const compAddress = kernelAccount?.getCompleteAddress().toString()
      assert(compAddress === currentAccount.completeAddress, "Address mismatch")

      return kernelAccount
    } catch (error) {
      console.error("Failed to get kernel account: ", error)
      return
    }
  }

  //// External functions ////
  const createSecretKey = async (isImport: boolean) => {
    const latestIndex = AccountStorage.getTotalAccountLen()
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
      assert(pxe, "pxe not found")
      // const address = await computeAztecAddress(pxe, secretKey, ACCOUNT_ADDRESS_SALT)
      // const first2Bytes = address.toString().slice(0, 6)
      await createWebAuthn(secretKey.toString(), latestIndex.toString())
    }

    assert(secretKey, "secretKey not found")
    setPendingMasterSecretKey(secretKey)
  }

  const createAccount = async (isImport: boolean) => {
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
    assert(pendingMasterSecretKey, "pendingMasterSecretKey not found")
    assert(webAuthnAuthenticator, "webAuthnAuthenticator not found")

    let kernelAccount
    if (isImport) {
      kernelAccount = await getKernelAccountWallet(
        pxe,
        pendingMasterSecretKey,
        webAuthnAuthenticator,
        ACCOUNT_ADDRESS_SALT, // TODO: use secret key as salt?
      )
    } else {
      try {
        const deployer = (await getTestAccounts(pxe))[0]
        const fpcAddress = await AddressStorage.getFpcAddress()

        // Create kernel account
        kernelAccount = await createKernelAccountWallet(
          pxe,
          pendingMasterSecretKey,
          webAuthnAuthenticator,
          deployer,
          ACCOUNT_ADDRESS_SALT,
          fpcAddress ? { fpcAddress } : undefined,
          NetworkStorage.isProd(),
        )
      } catch (error) {
        console.error("Failed to create kernel account:", error)
        throw error
      }
    }

    console.log("kernelAccount in createAccount: ", kernelAccount?.getAddress().toString())

    if (kernelAccount) {
      const authKey = webAuthnAuthenticator.getAuthKey()

      AccountStorage.addAccount({
        name: accountName,
        completeAddress: kernelAccount.getCompleteAddress().toString(),
        signKeyConfig: {
          type: SIGN_KEY_TYPE.WEB_AUTHN,
          webauthnData: {
            credentialId: authKey.credentialId,
            pubkey: authKey.publicKey.toString("hex"),
          },
          ecdsaKey: "",
          schnorrKey: "",
        },
        tokens: [],
        transactions: [],
      })

      AccountStorage.setCurrentIndex(latestIndex)

      setMasterSecretKey(pendingMasterSecretKey)
      setKernelAccount(kernelAccount)

      const deployer = (await getTestAccounts(pxe))[0]
      await sendEmptyTxs(deployer, 3)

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

    const webAuthnData = AccountStorage.getWebAuthnDataForCurrentAccount()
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
      const webAuthnData = AccountStorage.getWebAuthnDataForCurrentAccount()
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
          if (!kernelAccount) {
            console.warn("kernelAccount not found")
            return
          }
          await reloadWC(kernelAccount)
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
  }, [accountExists, masterSecretKey, kernelAccount])

  return {
    showWebAuthnModal,
    masterSecretKey,
    accountExists,
    kernelAccount,
    createAccount,
    removeAccount,
    switchAccount,
    recoverSecretKey,
    createSecretKey,
  }
}
