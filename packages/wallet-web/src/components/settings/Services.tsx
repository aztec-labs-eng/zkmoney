import { useState } from "react"
import { Save, Info, Check } from "lucide-react"
import { usePXEContext } from "src/contexts"
import { createPXEClient } from "@aztec/aztec.js"

// TODO: add encrypted blob service config ( url )
export function Services() {
  const { pxeURL, changePXEURL } = usePXEContext()
  const [url, setUrl] = useState("")
  const [isSaved, setIsSaved] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")

  const handleSave = async () => {
    console.log("handleSave...", url)
    if (!url) {
      setErrorMessage("URL cannot be empty.")
      return
    }

    try {
      const pxe = createPXEClient(url)
      const ret = await pxe.getPXEInfo()
      console.log("ret", ret.pxeVersion)
      if (ret.pxeVersion !== "0.1.0") {
        setErrorMessage("Invalid PXE VERSION.")
        return
      }

      changePXEURL(url)
      setIsSaved(true)
      setErrorMessage("")
      setTimeout(() => setIsSaved(false), 3000) // Hide check after 3 seconds
    } catch {
      setErrorMessage("Invalid PXE URL.")
      return
    }
  }

  return (
    <div className="space-y-8 max-w-full px-4 mb-6">
      <div>
        <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
          Service Configurations
        </h2>
        <p className="text-gray-600 dark:text-gray-400 mb-8">
          You can override some of our default service configurations here in case you need to.
          Proceed at your own risk.
        </p>
      </div>
      <div className="space-y-4">
        <div>
          <label className="flex items-center gap-2 text-gray-800 dark:text-gray-200 font-medium mb-2">
            PXE Service
            <div className="group relative">
              <Info className="w-4 h-4 text-gray-400" />
              <span className="absolute bottom-full left-1/2 ml-6 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                {"PXE (Private Execution Environment) is a client-side library"}
                <br />
                {"for the execution of private operations, e.g. proving."}
              </span>
            </div>
          </label>
          <div className="flex flex-col items-start gap-2">
            <div className="flex items-center gap-4">
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="w-96 p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter PXE URL"
              />

              <div className="flex items-center space-x-2">
                <button
                  className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
                  onClick={handleSave}
                >
                  <Save className="w-4 h-4 text-right" />
                  Save
                </button>
                {isSaved && (
                  <div className="flex items-center justify-center w-8 h-8 bg-transparent">
                    <Check className="w-5 h-5 text-green-500" />
                  </div>
                )}
              </div>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-400">Current URL: {pxeURL}</p>
          </div>
          {errorMessage && <p className="mt-2 text-red-500 text-sm">{errorMessage}</p>}
        </div>
      </div>
    </div>
  )
}
