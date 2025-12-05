import { useEffect, useState } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { KeyValueTable } from "./KeyValueTable"
import { ArrayTable } from "./ArrayTable"
import { BlockInfo } from "./BlockInfo"
import { NodeInfo } from "@aztec/aztec.js/contracts"

interface PXEInfo {
  nodeInfo: NodeInfo | null
  contracts: any[]
  senders: any[]
  accounts: any[]
  blockNumber: number
  block: any
  error: string | null
}

interface PXEInfoProps {
  activeSection: string
}

export function PXEInfo({ activeSection }: PXEInfoProps) {
  // const { pxe, aztecNode } = useAztecContext()
  const { obsidionWallet } = useAztecContext()
  const pxe = obsidionWallet?.pxe
  const aztecNode = obsidionWallet?.node
  const [pxeInfo, setPxeInfo] = useState<PXEInfo>({
    nodeInfo: null,
    contracts: [],
    senders: [],
    accounts: [],
    blockNumber: 0,
    block: null,
    error: null,
  })
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    fetchPXEInfo()
  }, []) // Removed unnecessary dependency 'pxe'

  const fetchPXEInfo = async () => {
    if (!pxe || !aztecNode) {
      setPxeInfo((prev) => ({ ...prev, error: "PXE not initialized" }))
      setIsLoading(false)
      return
    }

    try {
      const [nodeInfo, contracts, accounts, senders, blockNumber, block] = await Promise.all([
        aztecNode.getNodeInfo(),
        pxe.getContracts(),
        pxe.getRegisteredAccounts(),
        pxe.getSenders(),
        aztecNode.getBlockNumber(),
        aztecNode.getBlock(await aztecNode.getBlockNumber()),
      ])

      setPxeInfo({
        nodeInfo,
        contracts,
        accounts,
        senders,
        blockNumber,
        block,
        error: null,
      })
    } catch (error) {
      setPxeInfo((prev) => ({
        ...prev,
        error: `Error fetching PXE info: ${error instanceof Error ? error.message : String(error)}`,
      }))
    } finally {
      setIsLoading(false)
    }
  }

  if (isLoading) {
    return (
      <div className="p-6">
        <div className="animate-pulse text-gray-500 dark:text-gray-400">
          Loading PXE information...
        </div>
      </div>
    )
  }

  if (pxeInfo.error) {
    return (
      <div className="p-6">
        <div className="text-red-500 dark:text-red-400">{pxeInfo.error}</div>
      </div>
    )
  }

  const renderContent = () => {
    switch (activeSection) {
      case "node-info":
        return (
          pxeInfo.nodeInfo && (
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-950">
              <div className="border-b border-gray-200 px-6 py-4 dark:border-gray-800">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                  Node Information
                </h2>
              </div>
              <div className="p-6">
                <KeyValueTable data={pxeInfo.nodeInfo} />
              </div>
            </div>
          )
        )
      case "contracts":
        return (
          pxeInfo.contracts?.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-950">
              <div className="border-b border-gray-200 px-6 py-4 dark:border-gray-800">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                  Contracts
                </h2>
              </div>
              <div className="p-6">
                <ArrayTable data={pxeInfo.contracts} columnName="Contract Address" />
              </div>
            </div>
          )
        )
      case "senders":
        return (
          pxeInfo.senders?.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-950">
              <div className="border-b border-gray-200 px-6 py-4 dark:border-gray-800">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">Senders</h2>
              </div>
              <div className="p-6">
                <ArrayTable data={pxeInfo.senders} columnName="Sender" />
              </div>
            </div>
          )
        )
      case "accounts":
        return (
          pxeInfo.accounts?.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-950">
              <div className="border-b border-gray-200 px-6 py-4 dark:border-gray-800">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                  Registered Accounts
                </h2>
              </div>
              <div className="p-6">
                <ArrayTable data={pxeInfo.accounts} columnName="Account" />
              </div>
            </div>
          )
        )
      case "block":
        return <BlockInfo blockNumber={pxeInfo.blockNumber} block={pxeInfo.block} />
      default:
        return null
    }
  }

  return (
    <div className="p-6">
      {renderContent()}
      <div className="mt-6">
        <button
          onClick={fetchPXEInfo}
          className="rounded-md bg-purple-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:ring-offset-2 dark:bg-blue-600 dark:hover:bg-blue-700 dark:focus:ring-blue-400"
        >
          Refresh Information
        </button>
      </div>
    </div>
  )
}
