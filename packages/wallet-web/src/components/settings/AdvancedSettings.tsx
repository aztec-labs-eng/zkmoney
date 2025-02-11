import { ToggleLeft, ToggleRight } from "lucide-react"
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"

export function AdvancedSettings() {
  const { showGetInfo, setShowGetInfo } = useAdvancedSettingsContext()

  return (
    <div className="space-y-8 max-w-full mb-6">
      {/* Get Info Section */}
      <div className="px-4 flex justify-between items-start mb-2">
        <div className="flex flex-col mb-4">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Get Info</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Toggle a tool bar to see all of your pxe information.
          </p>
        </div>

        <div className="flex items-center justify-between mt-2">
          <button
            onClick={() => setShowGetInfo(!showGetInfo)}
            className="focus:outline-none"
            aria-label={`Toggle PXE information`}
          >
            {showGetInfo ? (
              <ToggleRight className="w-10 h-10 text-blue-600" />
            ) : (
              <ToggleLeft className="w-10 h-10 text-gray-400" />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

import { useState } from "react"
import { ChevronDown, ToggleLeft, ToggleRight } from "lucide-react"
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"

export function AdvancedSettings() {
  const { showNotes, setShowNotes, showGetInfo, setShowGetInfo } = useAdvancedSettingsContext()

  return (
    <div className="space-y-8 max-w-full mb-6">
      {/* Incoming Notes Section
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
          <div>
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Incoming Notes</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Toggle a tool bar to see all of your notes.
            </p>
          </div>

          <div className="relative mt-2 md:mt-0 md:ml-4">
            <button
              onClick={() => setShowNotes(!showNotes)}
              className="focus:outline-none"
              aria-label={`Toggle incoming notes service`}
            >
              {showNotes ? (
                <ToggleRight className="w-10 h-10 text-blue-600" />
              ) : (
                <ToggleLeft className="w-10 h-10 text-gray-400" />
              )}
            </button>
          </div>
        </div>
      </div> */}

      {/* Get Info Section */}
      <div className="px-4 flex justify-between items-start mb-2">
        <div className="flex flex-col mb-4">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Get Info</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Toggle a tool bar to see all of your pxe information.
          </p>
        </div>

        <div className="flex items-center justify-between mt-2">
          <button
            onClick={() => setShowGetInfo(!showGetInfo)}
            className="focus:outline-none"
            aria-label={`Toggle PXE information`}
          >
            {showGetInfo ? (
              <ToggleRight className="w-10 h-10 text-blue-600" />
            ) : (
              <ToggleLeft className="w-10 h-10 text-gray-400" />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
