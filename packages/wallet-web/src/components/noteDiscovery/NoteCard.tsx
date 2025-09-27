import React from "react"
import { NoteStore } from "@obsidion/front-core"

interface NoteCardProps {
  note: NoteStore
}

export const NoteCard: React.FC<NoteCardProps> = ({ note }) => {
  const truncateMiddle = (str: string, maxLength = 25) => {
    if (str.length <= maxLength) return str
    const start = str.slice(0, 13)
    const end = str.slice(-10)
    return `${start}...${end}`
  }

  const formatValue = (value: string | undefined) => {
    console.log("value: ", value)
    if (!value || value === "N/A" || isNaN(Number(value))) {
      return "N/A"
    }
    return Number(value).toFixed(2)
  }

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg p-4 shadow-sm border border-gray-200 dark:border-gray-700 w-full">
      <div className="flex flex-col gap-4">
        {/* Asset Header */}
        <div className="flex items-center gap-2">
          {note.tokenLogo && <img src={note.tokenLogo} alt="logo" className="w-8 h-8" />}
          <div>
            <p className="font-medium text-gray-800 dark:text-gray-200">{note.tokenName}</p>
          </div>
        </div>

        {/* Balance Section */}
        <div className="flex flex-col gap-3">
          <div className="flex gap-2 justify-between">
            <div className="flex flex-col">
              <p className="text-sm text-primary/80 font-semibold dark:text-white">
                {formatValue(note.processedNote?.value)}
              </p>
              <p className="text-xs text-gray-400">
                {truncateMiddle(note.processedNote?.value || "")} {note.tokenSymbol}
              </p>
              <p className="text-xs text-gray-400">{truncateMiddle(note.owner)}</p>
              <p className="text-xs text-gray-400">
                {truncateMiddle(note.processedNote?.header.contract_address || "")}
              </p>
              <p className="text-xs text-gray-400">Block: {note.blockNumber}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
