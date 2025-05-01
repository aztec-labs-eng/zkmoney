import cn from "classnames"
import { useEffect, useState } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  XIcon,
  Shield,
  GlobeIcon,
  SquareArrowOutUpRight,
  AlertCircle,
  CheckCircle,
  Loader2,
} from "lucide-react"
import { AztecAddress, FieldsOf, TxReceipt, TxStatus } from "@aztec/aztec.js"
import { compAddrToAztecAddrStr, EXPLORER_URL, shortenAddress } from "src/utils"
import { useAccountContext, useAssetContext, useUIConfigContext, useNetworkContext } from "src/contexts"
import { Asset, TokenAction, TokenInTxService } from "src/types"
import { AccountStorage, TransactionService } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail } from "src/hooks/useEmail"
import { Loader, Error, Valid } from "./animated"
import { AddressInput, CopyIconButton } from "."
import { AssetDropdown } from "./AssetDropdown"
import { lookupEmailAddress, EmailLookupResult, EMAIL_REGEX } from "src/utils/emailUtils"
import { useServiceStatus } from "src/hooks"
import { TokenTransactionResult } from "@obsidion/kernel"
import { useTokenAction } from "src/hooks/useTokenAction"

const DEBOUNCE_TIME = 2500

// Define a proper interface for email lookup status
interface EmailLookupStatus {
  success: boolean;
  message: string;
}

// Debounce function to delay execution
function debounce<T extends (...args: any[]) => any>(func: T, wait: number): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  
  return function(...args: Parameters<T>) {
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

function SendComponent({
  sendType,
  setSendType,
  isLoading,
  recipient,
  setRecipient,
  amount,
  handleAmountChange,
  isShieldOrUnshield,
  selectedAsset,
  amountError,
  emailLookupStatus,
  handleLookupEmail,
  lookupLoading,
  lastCheckedEmail,
  isEmailRecipient,
}: {
  sendType: "public" | "private"
  setSendType: (sendType: "public" | "private") => void
  isLoading: boolean
  recipient: { label: string; value: string }
  setRecipient: (recipient: { label: string; value: string }) => void
  amount: string
  handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  isShieldOrUnshield: boolean
  selectedAsset: Asset
  amountError: string | undefined
  emailLookupStatus: EmailLookupStatus | null
  handleLookupEmail: (force?: boolean) => Promise<void>
  lookupLoading: boolean
  lastCheckedEmail: string
  isEmailRecipient: boolean
}) {
  const amountValue = parseFloat(amount) || 0
  const dollarValue = (amountValue * selectedAsset.price).toFixed(2)

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">
          What type of transaction?
        </p>
        <div className="w-full max-w-md mx-auto">
          <div className="flex p-1 space-x-1 bg-gray-100 dark:bg-gray-700 rounded-lg">
            <button
              onClick={() => setSendType("private")}
              disabled={isLoading}
              className={`
        flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors
        ${
          sendType === "private"
            ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
            : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100"
        }
      `}
            >
              Private
            </button>
            <button
              onClick={() => setSendType("public")}
              disabled={isLoading}
              className={cn(
                "flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors",
                sendType === "public"
                  ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100",
              )}
            >
              Public
            </button>
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Recipient</p>
        <div>
          <AddressInput
            value={recipient}
            onChange={setRecipient}
            disabled={isLoading || lookupLoading}
            placeholder="e.g. Account 1 or email@example.com"
          />
          
          {/* Display email lookup with manual check button only */}
          {isEmailRecipient && (
            <div className="mt-2">
              {lookupLoading ? (
                <div className="flex items-center text-sm text-gray-500 dark:text-gray-400">
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Checking email...
                </div>
              ) : (
                <button
                  onClick={() => handleLookupEmail(true)}
                  className="px-3 py-1 text-sm font-medium rounded-md bg-purple-100 dark:bg-blue-900 text-purple-700 dark:text-blue-300 hover:bg-purple-200 dark:hover:bg-blue-800 transition-colors w-full"
                >
                  Check Email Registry
                </button>
              )}
            </div>
          )}

          {emailLookupStatus && (
            <div className={`mt-2 p-2 text-sm rounded-md 
              ${emailLookupStatus.success ? 
                'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300' : 
                'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'}`}>
              <div className="flex items-center">
                {emailLookupStatus.success ? 
                  <CheckCircle className="w-4 h-4 mr-2" /> : 
                  <AlertCircle className="w-4 h-4 mr-2" />}
                {emailLookupStatus.message}
              </div>
            </div>
          )}
        </div>
        
        {recipient.label !== recipient.value && !isEmailRecipient && (
          <div className="flex justify-end mr-2 -mb-4">
            <div className="text-xs text-gray-500 text-end dark:text-gray-400">
              {shortenAddress(recipient.value)}
            </div>
            <CopyIconButton size={3} text={recipient.value} />
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Amount</p>
        <div className="space-y-1">
          <input
            type="text"
            placeholder="e.g. 10"
            value={amount}
            onChange={handleAmountChange}
            disabled={isLoading}
            className={cn(
              "w-full p-2 border rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:border-purple-500 dark:focus:border-blue-500",
              amountError
                ? "border-red-500 dark:border-red-500 focus:ring-red-500 dark:focus:ring-red-500"
                : "border-gray-300 dark:border-gray-600 focus:ring-purple-500 dark:focus:ring-blue-500",
            )}
          />
          {amount && !amountError && (
            <p className="text-xs text-gray-500 dark:text-gray-400 pl-1">≈ ${dollarValue}</p>
          )}
          {amountError && (
            <p className="text-xs text-red-500 dark:text-red-400 pl-1">{amountError}</p>
          )}
        </div>
      </div>
      {isShieldOrUnshield && selectedAsset && (
        <div className="text-sm text-center text-green-500 dark:text-green-400">
          By specifying the current account as the recipient <br />
          you will send {amount} {selectedAsset.symbol} from{" "}
          <strong>{sendType === "private" ? "public" : "private"}</strong> to{" "}
          <strong>{sendType === "private" ? "private" : "public"}</strong> balance
        </div>
      )}
    </div>
  )
}

type SendTokenInput = {
  sendType: "public" | "private"
  recipient: { label: string; value: string }
  amount: string
}

export function AssetDetails({ onClose }: { onClose: () => void }) {
  const { selectedAction, updateSelectedAction } = useUIConfigContext()
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const {
    loadAssets,
    selectedAsset,
    saveSelectedAsset,
    assets,
    tokenService,
    abortBalanceLoading,
  } = useAssetContext()

  const { 
    sendTxHash,
    isLoading,
    error,
    setError,
    setSendTxHash,
    sendToken,
    shieldToken,
    unshieldToken,
  } = useTokenAction(tokenService ?? null)

  const { emailRegistryService } = useEmail()
  const [lookupLoading, setLookupLoading] = useState(false)
  const [emailLookupStatus, setEmailLookupStatus] = useState<EmailLookupStatus | null>(null)
  const [lastCheckedEmail, setLastCheckedEmail] = useState<string>("")
  const [queueId, setQueueId] = useState<string | null>(null)
  
  // Use the service status hook to track transaction progress
  useServiceStatus(tokenService, queueId)

  const [isShieldOrUnshield, setIsShieldOrUnshield] = useState<boolean>(false)
  const [sendType, setSendType] = useState<"public" | "private">("private")
  const [amount, setAmount] = useState<string>("")
  const [amountError, setAmountError] = useState<string>()
  const [recipient, setRecipient] = useState<{ label: string; value: string }>({
    label: "",
    value: "",
  })

  // Get the global singleton instance instead of creating a new one
  const transactionQueueService = TransactionQueueService.getInstance();
  
  // Initialize TransactionService
  useEffect(() => {
    TransactionService.initialize();
  }, []);

  // Check if recipient input is an email address
  const isEmailRecipient = EMAIL_REGEX.test(recipient.value)

  // Handle email registry lookup
  const handleLookupEmail = async (force = false) => {
    // Skip if not an email, already checking, or we've already checked this email (unless force=true)
    if (!isEmailRecipient || lookupLoading || (lastCheckedEmail === recipient.value && !force)) {
      return;
    }

    setLookupLoading(true);
    setEmailLookupStatus(null);

    try {
      const email = recipient.value;
      // Store that we're checking this email
      setLastCheckedEmail(email);
      
      const result = await lookupEmailAddress(email, emailRegistryService, pxe);
      
      if (result.success && result.address) {
        // Update the recipient with the found address
        setRecipient({
          label: `${email} (${shortenAddress(result.address)})`,
          value: result.address
        });
      }
      
      setEmailLookupStatus(result);
    } finally {
      setLookupLoading(false);
    }
  }
  
  // Create a debounced version of the lookup function with a longer delay (1500ms)
  const debouncedLookupEmail = debounce(handleLookupEmail, DEBOUNCE_TIME)
  
  // Add useEffect to automatically check email when recipient changes
  useEffect(() => {
    if (recipient.value !== lastCheckedEmail && isEmailRecipient) {
      setEmailLookupStatus(null)
    }
  }, [recipient.value, lastCheckedEmail])

  useEffect(() => {
    if (typeof window !== "undefined") {
      const storedConfig = localStorage.getItem("obsidion_send_token_input")
      if (storedConfig) {
        const config = JSON.parse(storedConfig)
        setSendType(config.sendType)
        setRecipient(config.recipient)
        setAmount(config.amount)
      }
    }
  }, [])

  useEffect(() => {
    if (!selectedAsset || !amount) {
      setAmountError(undefined)
      return
    }

    const parsedAmount = parseFloat(amount)
    if (isNaN(parsedAmount)) {
      return
    }

    const availableBalance =
      sendType === "private" ? selectedAsset.privateBalance : selectedAsset.publicBalance
    if (parsedAmount > availableBalance) {
      setAmountError(`Insufficient ${sendType} balance`)
    } else {
      setAmountError(undefined)
    }
  }, [amount, sendType, selectedAsset])

  useEffect(() => {
    if (sendType !== undefined || recipient !== undefined || amount !== undefined) {
      saveSendTokenInput()
    }
  }, [sendType, recipient, amount])

  const saveSendTokenInput = () => {
    const sendTokenInput: SendTokenInput = {
      sendType,
      recipient,
      amount,
    }
    localStorage.setItem("obsidion_send_token_input", JSON.stringify(sendTokenInput))
  }

  useEffect(() => {
    if (!kernelAccount || !recipient.value) return
    const address = kernelAccount.getAddress().toString()

    if (address === recipient.value) {
      setIsShieldOrUnshield(true)
    } else {
      setIsShieldOrUnshield(false)
    }
  }, [kernelAccount, recipient])

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleCloseAndReset()
      }
    }
    window.addEventListener("keydown", handleEscape)
    return () => window.removeEventListener("keydown", handleEscape)
  }, [onClose])

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    if (value === "" || /^\d*\.?\d*$/.test(value)) {
      setAmount(value)
    }
  }
  
  const handleBack = () => {
    if (isLoading) return
    updateSelectedAction(undefined)
    handleReset()
  }

  const handleConfirm = async () => {
    console.log("recipient: ", recipient)

    await abortBalanceLoading()

    if (!tokenService) {
      setError("Token service not available")
      return
    }

    if (!selectedAsset) {
      setError("No asset selected")
      return
    }

    if (amountError) {
      return
    }

    // Create a transaction queue item for better UX
    const newQueueId = transactionQueueService.addToQueue(
      `Sending ${amount} ${selectedAsset.symbol}`,
      110000 // 2 min 10 minute estimated duration
    )

    // Set the queue ID for status tracking with useServiceStatus
    setQueueId(newQueueId)
    handleCloseAndReset()

    transactionQueueService.updateStatus(
      newQueueId,
      "initializing",
      10
    )

    let txResult: TokenTransactionResult | undefined
    let transactionType = "send"

    const currentAccount = kernelAccount?.getAddress().toString()
    if (currentAccount === recipient.value && sendType === "private") {
      transactionType = "shield"
    } else if (currentAccount === recipient.value && sendType === "public") {
      transactionType = "unshield"
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      
      const recipientAddress = AztecAddress.isAddress(recipient.value)
        ? recipient.value
        : await compAddrToAztecAddrStr(recipient.value)

      const selectedToken = {
        address: selectedAsset.address,
        name: selectedAsset.name,
        symbol: selectedAsset.symbol,
        decimals: selectedAsset.decimals,
      }

      transactionQueueService.updateStatus(
        newQueueId,
        "proving and sending",
        40
      )

      switch (transactionType) {
        case "send":
          txResult = await sendToken(
            selectedToken, 
            recipientAddress, 
            amount, 
            sendType === "public"
          )
          break
        case "shield":
          return
        case "unshield":
          txResult = await unshieldToken(
            selectedAsset, 
            recipientAddress, 
            amount
          )
          break
      }

      if (!txResult) {
        return
      }

      const txHash = (await txResult.txHash).toString()
      setSendTxHash(txHash)
      
      // Add token transaction to account storage
      TransactionService.addTokenTransaction(
        transactionType as TokenAction,
        {
          address: selectedAsset.address,
          name: selectedAsset.name,
          symbol: selectedAsset.symbol,
          decimals: selectedAsset.decimals,
          logo: selectedAsset.logo,
          amount: Number(amount),
          price: selectedAsset.price,
        } as TokenInTxService,
        "success",
        txHash,
        recipient.value,
        newQueueId // Add queue ID here
      )

      transactionQueueService.updateStatus(
        newQueueId,
        "mining",
        80
      )

      // Wait for full transaction result first
      await txResult.txPromise
      
      // Update transaction with completion information with the correct timestamp
      TransactionService.updateTransactionCompletion(
        newQueueId, 
        "success", 
        Date.now()
      )

      transactionQueueService.updateStatus(
        newQueueId,
        "success",
        100,
        undefined,
        txHash
      )

      const recipientAccountState = (
        await Promise.all(
          AccountStorage.getAccounts().map(async (account) => {
            const address = await compAddrToAztecAddrStr(account.completeAddress)
            return { account, address }
          }),
        )
      ).find(({ address }) => address === recipientAddress)?.account

      if (recipientAccountState) {
        recipientAccountState.tokens.push(selectedAsset.address)
        AccountStorage.updateAccount(recipientAccountState.completeAddress, recipientAccountState)
      }

      loadAssets(true)

      // After transaction is complete, now you can close
      handleCloseAndReset();
    } catch (error: any) {
      console.error("Transaction error:", error)
      const completionTime = Date.now()
      setError("Transaction failed: " + (error.message || "Unknown error"))
      
      // Mark completion for failed transaction with the correct timestamp
      TransactionService.updateTransactionCompletion(newQueueId, "failed", completionTime)

      transactionQueueService.updateStatus(
        newQueueId,
        "failed",
        100,
        error.message || "Transaction failed"
      )
    }
  }

  const handleReset = () => {
    setRecipient({ label: "", value: "" })
    setAmount("")
    setSendType("private")
    setError(undefined)
    setSendTxHash(undefined)

    // Clear from localStorage
    localStorage.removeItem("obsidion_send_token_input")
  }

  const handleCloseAndReset = () => {
    onClose()
    updateSelectedAction(undefined)
    saveSelectedAsset(undefined)
    handleReset()
  }
  const handleClose = () => {
    onClose()
  }

  useEffect(() => {
    // Enable monitoring when component mounts
    TransactionService.enableMonitoring();
    
    // Cleanup: disable monitoring when component unmounts if no active transactions
    return () => {
      const queue = TransactionQueueService.getInstance().getQueue();
      if (queue.length === 0) {
        TransactionService.disableMonitoring();
      }
    };
  }, []);

  if (!selectedAsset) {
    return null
  }

  return (
    <>
      <div
        className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
        onClick={() => {
          handleCloseAndReset()
        }}
      />
      <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
        <div className="h-full flex flex-col p-6">
          <div className="flex justify-between items-center mb-6">
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100">Send Asset</p>
            <button
              onClick={handleCloseAndReset}
              className="ml-4 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-label="Close"
            >
              <XIcon className="w-6 h-6" />
            </button>
          </div>

          {!isLoading && !sendTxHash && !error && (
            <>
              <div className="flex flex-col gap-2 mb-1">
                <p className="text-sm font-bold text-gray-500 dark:text-gray-400">Pick an asset</p>
                <AssetDropdown
                  selectedAsset={selectedAsset}
                  assets={assets}
                  onAssetSelect={saveSelectedAsset}
                />
              </div>

              <div className="space-y-1 mb-4 flex items-center justify-between">
                <div className="text-xs font-light text-gray-500 dark:text-gray-400">
                  ${selectedAsset.price.toFixed(2)}
                </div>
                <div
                  className={cn(
                    "text-xs flex items-center",
                    selectedAsset.change >= 0
                      ? "text-green-500 dark:text-green-400"
                      : "text-red-500 dark:text-red-400",
                  )}
                >
                  {selectedAsset.change >= 0 ? (
                    <ArrowUpIcon className="w-3 h-3 mr-[2px]" />
                  ) : (
                    <ArrowDownIcon className="w-3 h-3 mr-[2px]" />
                  )}
                  ${(selectedAsset.changeAmount || 0).toFixed(2)} ({(selectedAsset.change || 0).toFixed(2)}%)
                </div>
              </div>

              <div className="mb-8">
                <p className="text-sm font-bold text-gray-500 dark:text-gray-400 mb-1">Balances</p>
                <div className="flex flex-col gap-3">
                  <div className="flex gap-2 justify-between">
                    <div className="flex gap-2 items-center justify-between w-full">
                      <p className="text-sm text-primary/80 font-semibold dark:text-white">
                        {selectedAsset.balance.toFixed(2)} {selectedAsset.symbol}
                      </p>
                      <p className="text-[10px] text-gray-400">
                        ${(selectedAsset.balance * selectedAsset.price).toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <div className="w-full rounded-lg gap-2 flex">
                    {selectedAsset.privateBalance > 0 && (
                      <div
                        style={{
                          width: `${(
                            ((selectedAsset.privateBalance * selectedAsset.price) /
                              (selectedAsset.balance * selectedAsset.price || 1)) *
                            100
                          ).toFixed(2)}%`,
                          minWidth: "fit-content",
                        }}
                        className="bg-primary/80 dark:bg-blue-900 h-full rounded-lg flex items-center justify-between px-3 py-2 gap-2 font-semibold shadow-md relative overflow-hidden"
                      >
                        {sendType === "private" && amount && (
                          <div
                            className="absolute inset-0 bg-white dark:bg-black opacity-40 transition-[width] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
                            style={{
                              width: `${Math.min(
                                100,
                                (parseFloat(amount) / selectedAsset.privateBalance) * 100,
                              )}%`,
                            }}
                          />
                        )}
                        <div className="flex flex-col relative z-10">
                          <p className="text-white text-sm">
                            ${(selectedAsset.privateBalance * selectedAsset.price).toFixed(2)}
                          </p>
                          <p className="text-[10px] text-white/50">
                            {selectedAsset.privateBalance.toFixed(2)} {selectedAsset.symbol}
                          </p>
                        </div>
                        <Shield className="w-3 h-3 text-white flex-shrink-0 relative z-10" />
                      </div>
                    )}
                    {selectedAsset.publicBalance > 0 && (
                      <div
                        className="h-full flex-1 rounded-lg bg-[#F9F5FD] dark:bg-gray-700 flex items-center justify-between px-3 py-2 gap-2 font-semibold relative overflow-hidden"
                        style={{ minWidth: "fit-content" }}
                      >
                        {sendType === "public" && amount && (
                          <div
                            className="absolute inset-0 bg-primary/80 dark:bg-gray-100 opacity-40 transition-[width] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
                            style={{
                              width: `${Math.min(
                                100,
                                (parseFloat(amount) / selectedAsset.publicBalance) * 100,
                              )}%`,
                            }}
                          />
                        )}
                        <GlobeIcon className="w-3 h-3 text-primary/80 dark:text-white flex-shrink-0 relative z-10" />
                        <div className="flex flex-col relative z-10">
                          <p className="text-primary/80 dark:text-white text-sm">
                            ${(selectedAsset.publicBalance * selectedAsset.price).toFixed(2)}
                          </p>
                          <p className="text-[10px] text-primary/50 dark:text-white/50">
                            {selectedAsset.publicBalance.toFixed(2)} {selectedAsset.symbol}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {!isLoading && !sendTxHash && !error && (
            <div className="">
              <SendComponent
                sendType={sendType}
                setSendType={setSendType}
                isLoading={isLoading}
                recipient={recipient}
                setRecipient={setRecipient}
                amount={amount}
                handleAmountChange={handleAmountChange}
                isShieldOrUnshield={isShieldOrUnshield}
                selectedAsset={selectedAsset}
                amountError={amountError}
                emailLookupStatus={emailLookupStatus}
                handleLookupEmail={handleLookupEmail}
                lookupLoading={lookupLoading}
                lastCheckedEmail={lastCheckedEmail}
                isEmailRecipient={isEmailRecipient}
              />
            </div>
          )}

          {/* {isLoading && (
            <div className="flex-col items-center justify-center gap-10 my-auto w-full">
              <Loader className="w-[150px] h-[150px] mx-auto" />
              <p className="text-md text-gray-500 dark:text-gray-400 text-center">
                Sending Transaction...
              </p>
            </div>
          )} */}

          {/* {!isLoading && error && (
            <div className="flex-col items-center justify-center gap-10 my-auto w-full">
              <Error className="w-[150px] h-[150px] mx-auto" />
              <p className="text-md text-gray-500 dark:text-gray-400 text-center">{error}</p>
            </div>
          )} */}

          {/* {!isLoading && !error && sendTxHash && (
            <div className="flex-col items-center justify-center gap-4 my-auto w-full">
              <Valid className="w-[150px] h-[150px] mx-auto" />
              <p className="text-md text-gray-500 dark:text-gray-400 mt-10 text-center">
                Transaction Sent!
              </p>
              <div className="flex items-center justify-center gap-2 my-2 text-center">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {shortenAddress("0x" + sendTxHash)}
                </span>
                <CopyIconButton text={"0x" + sendTxHash} size={4} />
                <a
                  href={`${EXPLORER_URL}${"0x" + sendTxHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                >
                  <SquareArrowOutUpRight className="w-4 h-4" />
                </a>
              <div className="flex items-center justify-center gap-2 my-2 text-center">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {shortenAddress("0x" + sendTxHash)}
                </span>
                <CopyIconButton text={"0x" + sendTxHash} size={4} />
                <a
                  href={`${EXPLORER_URL}${"0x" + sendTxHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                >
                  <SquareArrowOutUpRight className="w-4 h-4" />
                </a>
              </div>
            </div>
          )} */}

          <div className="mt-auto">
            {selectedAction && (
              <>
                {!isLoading && !sendTxHash && !error && (
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={handleCloseAndReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                    >
                      Close
                    </button>
                    <button
                      onClick={handleConfirm}
                      disabled={!amount || !!amountError || !recipient.value || lookupLoading || (isEmailRecipient && !emailLookupStatus?.success)}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading || !amount || !!amountError || !recipient.value || lookupLoading || (isEmailRecipient && !emailLookupStatus?.success)
                        ? "bg-purple-300 dark:bg-blue-500 dark:opacity-50 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                    >
                      Confirm
                    </button>
                  </div>
                )}
                {/* {!isLoading && !!sendTxHash && !error && (
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={handleReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                    >
                      New Transaction
                    </button>
                    <button
                      onClick={handleCloseAndReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                    >
                      Close
                    </button>
                  </div>
                )} */}
                {!isLoading && !sendTxHash && !!error && (
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={handleReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                    >
                      Try again
                    </button>
                    <button
                      onClick={handleCloseAndReset}
                      className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                    >
                      Close
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
}