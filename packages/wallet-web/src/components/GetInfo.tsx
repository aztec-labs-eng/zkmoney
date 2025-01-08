"use client"

import { useState } from "react"
import { Search, ChevronLeft, ChevronRight } from 'lucide-react'
import { PXEInfo } from "./GetInfoHelpers/pxeInfo"

const sections = [
  { id: "node-info", label: "Node Information" },
  { id: "contracts", label: "Contracts" },
  { id: "accounts", label: "Registered Accounts" },
  { id: "block", label: "Block Information" }
]

export default function GetInfo() {
  const [activeSection, setActiveSection] = useState("node-info")
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  
  return (
    <div className="flex h-screen bg-white dark:bg-gray-950">
      <div className={`relative h-full flex-shrink-0 flex flex-col border-r border-gray-200 dark:border-gray-800 transition-all duration-300 ease-in-out ${
        isSidebarCollapsed ? "w-16" : "w-64"
      }`}>
        <div className="flex-1 overflow-y-auto">
          <div className="p-4">
            <h2 className={`mb-4 text-lg font-semibold text-gray-900 dark:text-gray-100 transition-opacity duration-200 ${
              isSidebarCollapsed ? "opacity-0" : "opacity-100"
            }`}>
              PXE Dashboard
            </h2>
            <div className={`relative transition-opacity duration-200 ${
              isSidebarCollapsed ? "opacity-0" : "opacity-100"
            }`}>
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-gray-500 dark:text-gray-400" />
              <input
                type="search"
                placeholder="Search"
                className="w-full rounded-md border border-gray-200 bg-white px-8 py-2 text-sm outline-none focus:border-gray-400 focus:ring-2 focus:ring-gray-400 dark:border-gray-800 dark:bg-gray-950 dark:text-gray-100 dark:focus:border-gray-700 dark:focus:ring-gray-700"
              />
            </div>
          </div>
          <nav className="mt-4">
            {sections.map((section) => (
              <button
                key={section.id}
                className={`w-full flex items-center px-4 py-2 text-left text-sm transition-colors ${
                  activeSection === section.id
                    ? "bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100"
                    : "text-gray-600 hover:bg-gray-50 dark:text-gray-400 dark:hover:bg-gray-800"
                }`}
                onClick={() => setActiveSection(section.id)}
              >
                {isSidebarCollapsed ? (
                  <span className="mx-auto font-medium">{section.label.charAt(0)}</span>
                ) : (
                  <span className="truncate">{section.label}</span>
                )}
              </button>
            ))}
          </nav>
        </div>
        <button
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          className="absolute -right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-300 transition-colors"
        >
          {isSidebarCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto relative">
        <PXEInfo activeSection={activeSection} />
      </div>
    </div>
  )
}

