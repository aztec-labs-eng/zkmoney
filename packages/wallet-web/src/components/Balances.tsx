import { useEffect, useState } from "react"
import {
  GlassWater,
  Loader2,
  PlusCircleIcon,
  GlobeIcon,
  Shield,
  Send,
  MinusCircleIcon,
  Info,
  CopyIcon,
  CopyCheck,
} from "lucide-react"
import numeral from "numeral"
import { Asset } from "src/types"
import { useAssetContext, useUIConfigContext, useNetworkContext } from "src/contexts"
import { shortenAddress } from "src/utils"
import { useCopyText } from "src/hooks"
import {
  FaucetService,
  TransactionService,
  TransactionQueueService,
  TokenStorage,
  getSupportedTokenClasses,
} from "src/backend"
import { AddTokenModal, RemoveTokenModal } from "./modals"
import { AztecAddress } from "@aztec/aztec.js"

const ITEMS_PER_PAGE = 10

export function Balance() {
  const { pxe, aztecNode, isPXESynched } = useNetworkContext()
  const { assets, loadAssets, assetsLoading, saveSelectedAsset, tokenService } = useAssetContext()
  const { updateSelectedAction } = useUIConfigContext()

  const [faucetService, setFaucetService] = useState<FaucetService | null>(null)

  const [isFaucetLoading, setIsFaucetLoading] = useState(false)

  const [isAddTokenModalOpen, setIsAddTokenModalOpen] = useState(false)
  const [isRemoveTokenModalOpen, setIsRemoveTokenModalOpen] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)

  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE
  const endIndex = startIndex + ITEMS_PER_PAGE
  const currentAssets = assets?.slice(startIndex, endIndex) || []

  useEffect(() => {
    if (!tokenService) return
    const handleGetAssets = async () => {
      await tokenService.updateAssetPrices()
      await loadAssets(false)
    }

    handleGetAssets()
  }, [tokenService])

  useEffect(() => {
    if (!tokenService) return

    const faucetService = new FaucetService(tokenService)
    setFaucetService(faucetService)
  }, [tokenService])

  const handleFaucet = async () => {
    console.log("handleFaucet...")
    if (!faucetService) return
    console.log("faucetService in Balances.tsx", faucetService)

    // Create transaction queue item - estimated 20s for full process
    const queueService = TransactionQueueService.getInstance()
    const queueId = queueService.addToQueue("Receiving Faucet Tokens", 150000)
    queueService.updateStatus(queueId, "signing", 10)

    setIsFaucetLoading(true)
    try {
      // Update queue status to indicate processing
      queueService.updateStatus(queueId, "simulating", 30)

      // Request tokens from the faucet
      const result = await faucetService.deployAndFaucet()

      queueService.updateStatus(queueId, "proving", 50)

      if (result.success) {
        // Update queue status to success
        queueService.updateStatus(queueId, "success", 100, undefined, result.txHash)

        // Get current time for successful completion
        const completionTime = Date.now()

        if (result.tokens.length > 0) {
          // Create a transaction record for each token received
          result.tokens.forEach((token) => {
            if (result.txHash) {
              TransactionService.addFaucetTransaction(token, "success", result.txHash, queueId)
            }
          })
          // } else {
          //   // If no tokens were received but operation was successful, create a generic transaction
          //   TransactionService.createQueueLinkedTransaction(
          //     queueId,
          //     result.txHash, // Pass the real tx hash if available
          //     "mint",
          //     null,
          //     undefined,
          //   )
        }

        // Update transaction timestamp and endTime in account storage
        TransactionService.updateTransactionCompletion(queueId, "success", completionTime)

        // Refresh asset list to show new tokens
        await loadAssets(true)
      } else {
        // Handle error case
        queueService.updateStatus(
          queueId,
          "failed",
          100,
          result.error || "Failed to get faucet tokens",
        )
      }
    } catch (error) {
      console.error("Faucet error:", error)
      // Update queue status to failed with error message
      queueService.updateStatus(
        queueId,
        "failed",
        100,
        error instanceof Error ? error.message : "Failed to get faucet tokens",
      )
    } finally {
      setIsFaucetLoading(false)
    }
  }

  const handleAddToken = async (
    address: string,
    name: string,
    symbol: string,
    decimals: number,
  ) => {
    console.log("Adding token...", address, name, symbol, decimals)
    if (!pxe || !aztecNode) {
      console.error("PXE or Aztec Node not found")
      return
    }

    try {
      const contract = await aztecNode.getContract(AztecAddress.fromString(address))
      if (!contract) {
        console.error("Contract not found in Aztec Node")
        return
      }

      let TokenContractArtifact
      const supportedTokenClasses = await getSupportedTokenClasses()
      const tokenClass = Object.values(supportedTokenClasses).find(
        (tokenClass) => tokenClass.CLASS_ID === contract.currentContractClassId.toString(),
      )
      if (!tokenClass) {
        throw new Error("Unsupported token contract")
      }
      TokenContractArtifact = tokenClass.ARTIFACT

      await pxe.registerContract({
        instance: contract,
        artifact: TokenContractArtifact,
      })

      // Just add the token globally now
      TokenStorage.addToken({ address, name, symbol, decimals })
      loadAssets(true)
    } catch (error) {
      console.error("Error adding token:", error)
      throw error
    }
  }

  const getAssetPrivateBalancePercentage = (asset: Asset) => {
    return (
      ((asset.privateBalance * asset.price) / (asset.balance * asset.price || 1)) *
      100
    ).toFixed(2)
  }

  const handleRemoveToken = async (address: string) => {
    console.log("handleRemoveToken...", address)
    // Just remove the token globally
    TokenStorage.removeToken(address)
    //TODO: This might be an issue, need to review this
    await loadAssets(true)
  }

  return (
    <>
      {!pxe || !isPXESynched ? (
        <div className="px-6 py-4 flex justify-center items-center h-80">
          <div className="flex flex-col items-center animate-fadeIn">
            <p className="text-lg text-gray-600 dark:text-gray-400 my-15">
              Loading Obsidion Wallet...
            </p>
            <div className="mt-10 animate-spin rounded-full h-24 w-24 border-b-2 border-primary dark:border-blue-500"></div>
          </div>
        </div>
      ) : (
        <>
          <div className="px-6 py-4">
            <div className="flex gap-4 items-center mb-1">
              <p className="text-xl font-semibold text-gray-800 dark:text-white">Assets</p>
              <div className="flex items-center gap-2">
                <div className="group relative">
                  <button
                    onClick={handleFaucet}
                    className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
                  >
                    {isFaucetLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <GlassWater className="w-4 h-4" />
                    )}
                  </button>
                  <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                    {isFaucetLoading ? "Getting Faucet Tokens" : "Claim Faucet Tokens"}
                  </span>
                </div>
                <div className="group relative">
                  <button
                    onClick={() => setIsAddTokenModalOpen(true)}
                    className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
                  >
                    <PlusCircleIcon className="w-4 h-4" />
                  </button>
                  <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                    Add Token
                  </span>
                </div>
                <div className="group relative">
                  <button
                    onClick={() => setIsRemoveTokenModalOpen(true)}
                    className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
                  >
                    <MinusCircleIcon className="w-4 h-4" />
                  </button>
                  <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                    Remove Token
                  </span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 mt-8">
              {currentAssets.map((asset, index) => (
                <div
                  key={index}
                  className="bg-white dark:bg-gray-800 rounded-lg p-4 mb-4 shadow-sm border border-gray-200 dark:border-gray-700 w-full"
                >
                  <div className="flex flex-col gap-4">
                    {/* Asset Header */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {asset.logo !== "" && (
                          <img src={asset.logo} alt="logo" className="w-8 h-8" />
                        )}
                        <div>
                          <p className="font-medium text-gray-800 dark:text-gray-200">
                            {asset.name}
                          </p>
                          <p className="text-xs text-gray-400">
                            {numeral(asset.price).format("$0,0.00")}
                          </p>
                        </div>
                      </div>
                      <div className="group relative">
                        <Info className="w-5 h-5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200" />
                        <div className="absolute text-left right-0 bottom-full mb-2 w-72 p-4 bg-white dark:bg-gray-800 shadow-lg rounded-md border border-gray-200 dark:border-gray-700 z-10 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200">
                          <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-3 border-b border-gray-200 dark:border-gray-700 pb-2">
                            Token Details
                          </h4>
                          <div className="space-y-3">
                            <div className="pt-2">
                              <span className="text-xs font-medium text-gray-500 dark:text-gray-400 block mb-1">
                                Contract Address
                              </span>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-sm text-gray-800 dark:text-gray-200 font-mono">
                                  {shortenAddress(asset.address)}
                                </span>
                                <AddressCopyButton address={asset.address} />
                              </div>
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                              <div>
                                <span className="text-xs font-medium text-gray-500 dark:text-gray-400 block mb-1">
                                  Symbol
                                </span>
                                <span className="text-sm text-gray-800 dark:text-gray-200">
                                  {asset.symbol}
                                </span>
                              </div>
                              <div>
                                <span className="text-xs font-medium text-gray-500 dark:text-gray-400 block mb-1">
                                  Decimals
                                </span>
                                <span className="text-sm text-gray-800 dark:text-gray-200">
                                  {asset.decimals}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Balance Section */}
                    <div className="flex flex-col gap-3">
                      <div className="flex gap-2 justify-between">
                        <div className="flex flex-col">
                          <p className="text-sm text-primary/80 font-semibold dark:text-white">
                            {numeral(asset.balance * asset.price).format("$0,0.00")}
                          </p>
                          <p className="text-[10px] text-gray-400">
                            {numeral(asset.balance).format("0,0.[00]")} {asset.symbol}
                          </p>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center justify-end gap-2">
                          <div className="group relative">
                            <button
                              onClick={() => {
                                updateSelectedAction("send")
                                saveSelectedAsset(asset)
                              }}
                              className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
                              // title="Send"
                            >
                              <Send className="w-4 h-4" />
                            </button>
                            <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                              Send
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className=" w-full rounded-lg gap-2 flex">
                        {asset.privateBalance > 0 && (
                          <div
                            style={{
                              width: `${getAssetPrivateBalancePercentage(asset)}%`,
                              minWidth: "fit-content",
                            }}
                            className="bg-primary/80 dark:bg-blue-900 h-full rounded-lg flex items-center justify-between px-3 py-2 gap-2 font-semibold shadow-md"
                          >
                            <div className="flex flex-col">
                              <p className="text-white text-sm">
                                {numeral(asset.privateBalance * asset.price).format("$0,0.00")}
                              </p>
                              <p className="text-[10px] text-white/50">
                                {numeral(asset.privateBalance).format("0,0.[00]")} {asset.symbol}
                              </p>
                            </div>
                            <Shield className="w-3 h-3 text-white flex-shrink-0" />
                          </div>
                        )}
                        {asset.publicBalance > 0 && (
                          <div
                            className="h-full flex-1 rounded-lg bg-[#F9F5FD] dark:bg-gray-700 flex items-center justify-between px-3 py-2 gap-2 font-semibold"
                            style={{ minWidth: "fit-content" }}
                          >
                            <GlobeIcon className="w-3 h-3 text-primary/80 dark:text-white flex-shrink-0" />
                            <div className="flex flex-col">
                              <p className="text-primary/80 dark:text-white text-sm">
                                {numeral(asset.publicBalance * asset.price).format("$0,0.00")}
                              </p>
                              <p className="text-[10px] text-primary/50 dark:text-white/50">
                                {numeral(asset.publicBalance).format("0,0")} {asset.symbol}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {!assets ||
              (assets.length === 0 && (
                <div className="py-5 mt-4 items-center text-center space-y-4">
                  {assetsLoading ? (
                    <>
                      <h2 className="text-gray-800 dark:text-gray-200">Loading assets...</h2>
                      <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
                    </>
                  ) : (
                    <>
                      <h2 className="text-gray-800 dark:text-gray-200">No assets found</h2>
                    </>
                  )}
                </div>
              ))}
          </div>

          <AddTokenModal
            opened={isAddTokenModalOpen}
            onClose={() => setIsAddTokenModalOpen(false)}
            onSave={handleAddToken}
          />
          <RemoveTokenModal
            opened={isRemoveTokenModalOpen}
            tokenService={tokenService}
            onClose={() => setIsRemoveTokenModalOpen(false)}
            onSave={handleRemoveToken}
          />
        </>
      )}
    </>
  )
}

// Helper component for copying addresses within the tooltip
function AddressCopyButton({ address }: { address: string }) {
  const { copied, copyText } = useCopyText()
  const [showTooltip, setShowTooltip] = useState(false)

  const handleCopy = () => {
    copyText(address)
  }

  return (
    <button
      onClick={handleCopy}
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors relative"
    >
      {copied ? (
        <CopyCheck className="w-4 h-4 text-purple-500 dark:text-blue-400" />
      ) : (
        <CopyIcon className="w-4 h-4" />
      )}
      {showTooltip && (
        <span className="absolute bottom-full right-0 transform translate-y-1 mb-1 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md whitespace-nowrap">
          {copied ? "Copied!" : "Copy"}
        </span>
      )}
    </button>
  )
}
