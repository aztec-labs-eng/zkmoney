import { useState } from "react"
import { Save, Info, Check } from "lucide-react"
import { usePXEContext } from "src/contexts"
import { createPXEClient } from "@aztec/aztec.js"

const PXE_URL_SUGGESTIONS = ["http://localhost:8080", "https://pxe.obsidion.xyz"]

const L1_RPC_URL_SUGGESTIONS = ["http://localhost:8545", "https://pxe.obsidion.xyz"]

// TODO: add encrypted blob service config ( url )
export function Services() {
  const { pxeURL, changePXEURL } = usePXEContext()

  const [pxeUrl, setPxeUrl] = useState("")
  const [l1RpcUrl, setL1RpcUrl] = useState(localStorage.getItem("eth_rpc_url") || "")

  const [isPXEURLSaved, setIsPXEURLSaved] = useState(false)
  const [isL1RPCSaved, setIsL1RPCSaved] = useState(false)

  const [errorMessagePXEURL, setErrorMessagePXEURL] = useState("")
  const [errorMessageL1RPC, setErrorMessageL1RPC] = useState("")

  const [isPXEInputFocused, setIsPXEInputFocused] = useState(false)
  const [isL1RPCInputFocused, setIsL1RPCInputFocused] = useState(false)

  const handleSave = async () => {
    console.log("handleSave...", pxeUrl)
    if (!pxeUrl) {
      setErrorMessagePXEURL("URL cannot be empty.")
      return
    }

    try {
      const pxe = createPXEClient(pxeUrl)
      const ret = await pxe.getPXEInfo()
      console.log("ret", ret.pxeVersion)
      if (ret.pxeVersion !== "0.1.0") {
        setErrorMessagePXEURL("Invalid PXE VERSION.")
        return
      }

      changePXEURL(pxeUrl)
      setIsPXEURLSaved(true)
      setErrorMessagePXEURL("")
      setTimeout(() => setIsPXEURLSaved(false), 3000) // Hide check after 3 seconds
    } catch {
      setErrorMessagePXEURL("Invalid PXE URL.")
      return
    }
  }

  const handleSaveL1Rpc = async () => {
    console.log("handleSave...", l1RpcUrl)
    if (!l1RpcUrl) {
      setErrorMessageL1RPC("URL cannot be empty.")
      return
    }

    try {
      localStorage.setItem("eth_rpc_url", l1RpcUrl)
      setIsL1RPCSaved(true)
      setErrorMessageL1RPC("")
      setTimeout(() => setIsL1RPCSaved(false), 3000) // Hide check after 3 seconds
    } catch {
      setErrorMessageL1RPC("Invalid L1 RPC URL.")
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
            <div className="relative w-96">
              <input
                type="text"
                value={pxeUrl}
                onChange={(e) => setPxeUrl(e.target.value)}
                onFocus={() => setIsPXEInputFocused(true)}
                onBlur={() => setTimeout(() => setIsPXEInputFocused(false), 200)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter PXE URL"
              />
              {isPXEInputFocused && (
                <div className="absolute left-0 right-0 top-[calc(100%+8px)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
                  {PXE_URL_SUGGESTIONS.filter((suggestion) => suggestion !== pxeURL).map(
                    (suggestion, index) => (
                      <div
                        key={index}
                        className="px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                        onClick={() => setPxeUrl(suggestion)}
                      >
                        {suggestion}
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center space-x-2">
              <button
                className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
                onClick={handleSave}
              >
                <Save className="w-4 h-4 text-right" />
                Save
              </button>
              {isPXEURLSaved && (
                <div className="flex items-center justify-center w-8 h-8 bg-transparent">
                  <Check className="w-5 h-5 text-green-500" />
                </div>
              )}
            </div>
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400">Current URL: {pxeURL}</p>
        </div>
        {errorMessagePXEURL && <p className="mt-2 text-red-500 text-sm">{errorMessagePXEURL}</p>}
      </div>
      <div className="space-y-4">
        <label className="flex items-center gap-2 text-gray-800 dark:text-gray-200 font-medium mb-2">
          L1 RPC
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
            <div className="relative w-96">
              <input
                type="text"
                value={l1RpcUrl}
                onChange={(e) => setL1RpcUrl(e.target.value)}
                onFocus={() => setIsL1RPCInputFocused(true)}
                onBlur={() => setTimeout(() => setIsL1RPCInputFocused(false), 200)}
                className="w-full p-3 bg-transparent border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 text-gray-800 dark:text-gray-200"
                placeholder="Enter L1 RPC URL"
              />
              {isL1RPCInputFocused && (
                <div className="absolute left-0 right-0 top-[calc(100%+8px)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
                  {L1_RPC_URL_SUGGESTIONS.filter((suggestion) => suggestion !== l1RpcUrl).map(
                    (suggestion, index) => (
                      <div
                        key={index}
                        className="px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                        onClick={() => setL1RpcUrl(suggestion)}
                      >
                        {suggestion}
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center space-x-2">
              <button
                className="flex items-center font-medium gap-2 px-4 py-2 bg-purple-50 dark:bg-blue-900 text-purple-600 dark:text-white rounded-lg hover:bg-purple-100 dark:hover:bg-blue-800 cursor-pointer transition-colors whitespace-nowrap"
                onClick={handleSaveL1Rpc}
              >
                <Save className="w-4 h-4 text-right" />
                Save
              </button>
              {isL1RPCSaved && (
                <div className="flex items-center justify-center w-8 h-8 bg-transparent">
                  <Check className="w-5 h-5 text-green-500" />
                </div>
              )}
            </div>
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400">Current URL: {l1RpcUrl}</p>
        </div>
        {errorMessageL1RPC && <p className="mt-2 text-red-500 text-sm">{errorMessageL1RPC}</p>}
      </div>
    </div>
  )
}
