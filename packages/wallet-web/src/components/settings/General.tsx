import { useState } from "react"
import { ChevronDown, ToggleLeft, ToggleRight } from "lucide-react"
import { useUIConfigContext } from "src/contexts"
import { useUserPreferencesContext } from "src/contexts/useUserPreferencesContext"

export function General() {
  const [currency, setCurrency] = useState("USD")
  const { isDarkMode, toggleTheme } = useUIConfigContext()
  const { autoAddEmailRecipients, toggleAutoAddEmailRecipients } = useUserPreferencesContext()

  return (
    <>
      <div className="space-y-8 max-w-full mb-6">
        {/* Currency Selector Section */}
        <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
          <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
            <div>
              <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Currency</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Choose your preferred currency.
              </p>
            </div>

            <div className="relative mt-2 md:mt-0 md:ml-4">
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="block w-full md:w-auto px-4 py-2 pr-10 text-gray-900 bg-white border border-purple-500 dark:border-blue-500 rounded-md appearance-none focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-800 dark:text-gray-200"
              >
                <option className="pl-2" value="USD">
                  USD - United States Dollar
                </option>
                {/*<option className="pl-2" value="EUR">
                  EUR - Euro
                </option>
                <option className="pl-2" value="GBP">
                  GBP - British Pound
                </option>*/}
              </select>
              <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-700 dark:text-gray-300">
                <ChevronDown className="h-4 w-4" />
              </div>
            </div>
          </div>
        </div>

        {/* Theme Toggle Section */}
        <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
          <div className="px-4 flex justify-between items-start mb-2">
            <div className="flex flex-col mb-4">
              <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Dark Mode</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">Toggle dark mode.</p>
            </div>

            <div className="flex items-center justify-between mt-2">
              <button
                onClick={toggleTheme}
                className="focus:outline-none"
                aria-label={`Switch to ${isDarkMode ? "light" : "dark"} mode`}
              >
                {isDarkMode ? (
                  <ToggleRight className="w-10 h-10 text-blue-600" />
                ) : (
                  <ToggleLeft className="w-10 h-10 text-gray-400" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Auto-add Email Recipients Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex justify-between items-start mb-2">
          <div className="flex flex-col mb-4">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              Auto-add Email Recipients
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Automatically add email recipients to your contacts when sending assets via a
              recipients email address.
            </p>
          </div>

          <div className="flex items-center justify-between mt-2">
            <button
              onClick={toggleAutoAddEmailRecipients}
              className="focus:outline-none"
              aria-label={`${
                autoAddEmailRecipients ? "Disable" : "Enable"
              } auto-add email recipients`}
            >
              {autoAddEmailRecipients ? (
                <ToggleRight className="w-10 h-10 text-blue-600" />
              ) : (
                <ToggleLeft className="w-10 h-10 text-gray-400" />
              )}
            </button>
          </div>
        </div>
      </div>
    </>
  )
}
