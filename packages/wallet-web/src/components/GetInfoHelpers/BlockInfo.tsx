import { useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { KeyValueTable } from "./KeyValueTable"

interface BlockInfoProps {
  blockNumber: number
  block: any
}

const blockSections = [
  { id: "overview", label: "Overview" },
  { id: "header", label: "Header" },
  { id: "body", label: "Body" },
  { id: "archive", label: "Archive" },
]

export function BlockInfo({ blockNumber, block }: BlockInfoProps) {
  const [activeBlockSection, setActiveBlockSection] = useState("overview")
  const [isBlockSidebarCollapsed, setIsBlockSidebarCollapsed] = useState(false)

  const renderBlockContent = () => {
    switch (activeBlockSection) {
      case "overview":
        return (
          <div>
            <h3 className="text-lg font-semibold mb-4 text-gray-900 dark:text-gray-100">
              Block Overview
            </h3>
            <p className="text-gray-700 dark:text-gray-300 mb-2">Block Number: {blockNumber}</p>
            <p className="text-gray-700 dark:text-gray-300">
              Total Fields: {Object.keys(block).length}
            </p>
          </div>
        )
      case "header":
        return block.header ? (
          <div>
            <h3 className="text-lg font-semibold mb-4 text-gray-900 dark:text-gray-100">
              Block Header
            </h3>
            <KeyValueTable data={block.header} />
          </div>
        ) : null
      case "body":
        return block.body ? (
          <div>
            <h3 className="text-lg font-semibold mb-4 text-gray-900 dark:text-gray-100">
              Block Body
            </h3>
            <KeyValueTable data={block.body} />
          </div>
        ) : null
      case "archive":
        return block.archive ? (
          <div>
            <h3 className="text-lg font-semibold mb-4 text-gray-900 dark:text-gray-100">
              Block Archive
            </h3>
            <KeyValueTable data={block.archive} />
          </div>
        ) : null
      default:
        return null
    }
  }

  return (
    <div className="flex">
      <div
        className={`relative flex flex-col border-r border-gray-200 dark:border-gray-800 transition-all duration-300 ease-in-out ${
          isBlockSidebarCollapsed ? "w-16" : "w-64"
        }`}
      >
        <div className="flex-1 overflow-y-auto p-4">
          <h2
            className={`text-xl font-semibold mb-4 text-gray-900 dark:text-gray-100 ${
              isBlockSidebarCollapsed ? "hidden" : "block"
            }`}
          >
            Block Information
          </h2>
          <nav>
            {blockSections.map((section) => (
              <button
                key={section.id}
                onClick={() => setActiveBlockSection(section.id)}
                className={`w-full text-left px-4 py-2 rounded-md transition-colors ${
                  activeBlockSection === section.id
                    ? "bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100"
                    : "text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
                } ${isBlockSidebarCollapsed ? "justify-center" : ""}`}
              >
                {isBlockSidebarCollapsed ? section.label.charAt(0) : section.label}
              </button>
            ))}
          </nav>
        </div>
        <button
          onClick={() => setIsBlockSidebarCollapsed(!isBlockSidebarCollapsed)}
          className="absolute -right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400"
        >
          {isBlockSidebarCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
      </div>
      <div className="flex-1 p-6">
        <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-950">
          {renderBlockContent()}
        </div>
      </div>
    </div>
  )
}
