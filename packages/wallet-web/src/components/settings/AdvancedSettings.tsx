import { useState } from "react"
import { ChevronDown, ToggleLeft, ToggleRight } from "lucide-react"
import { useThemeContext } from "src/contexts/Theme"

export function AdvancedSettings() {
  const [toogleNotes, setToogleNotes] = useState(false)

  return (
    <div className="space-y-8 max-w-full mb-6">
      {/* Currency Selector Section */}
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
              onClick={() => setToogleNotes(!toogleNotes)}
              className="focus:outline-none"
              aria-label={`Toggle incoming notes service`}
            >
                {toogleNotes ? (
              <ToggleRight className="w-10 h-10 text-blue-600" />
            ) : (
              <ToggleLeft className="w-10 h-10 text-gray-400" />
            )}
          </button>
          </div>
        </div>
      </div>
    </div>
    // </div>
  )
}
