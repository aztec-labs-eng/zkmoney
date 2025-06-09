import { ToggleLeft, ToggleRight } from "lucide-react"
import { useUIConfigContext } from "src/contexts"
import { nukePXE } from "src/utils/nukePXE"
import nukePXEImage from "src/assets/nuke-pxe.png"
import { useEffect, useState } from "react"
import { NETWORK, NetworkStorage } from "src/backend"

export function AdvancedSettings() {
  const { showNotes, setShowNotes, showGetInfo, setShowGetInfo } = useUIConfigContext()
  const [loading, setLoading] = useState(false)
  const [countdown, setCountdown] = useState(3)
  const [error, setError] = useState<string | null>(null)

  const handleNukePXE = async () => {
    if (
      !window.confirm("This will erase all data in the PXE for the current network. Are you sure?")
    ) {
      return
    }

    setError(null)
    setLoading(true)
    setCountdown(3)

    // await 3 seconds to match the countdown
    await new Promise((resolve) => setTimeout(resolve, 3000))

    try {
      await nukePXE()
      setLoading(false)
      window.location.reload()
    } catch (error) {
      console.error("Error caught in handleNukePXEE:", error)
      setError(error instanceof Error ? error.message : "An unknown error occurred")
      setLoading(false)
    }
  }

  useEffect(() => {
    let timer: NodeJS.Timeout | null = null

    if (loading && countdown > 0) {
      timer = setTimeout(() => {
        setCountdown(countdown - 1)
      }, 1000)
    }

    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [loading, countdown])
  return (
    <div className={`space-y-8 max-w-full mb-6 ${loading ? "animate-screen-shake" : ""}`}>
      {/* Incoming Notes Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
          <div>
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              Incoming Notes
            </h3>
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
      </div>

      {/* Get Info Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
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

      {/* Nuke PXE Section. Temp: disable for sandbox */}
      {NetworkStorage.getNetworkSync().type === NETWORK.TESTNET && (
        <div className="flex flex-col gap-4">
          <div className="px-4 flex flex-col md:flex-row md:items-center md:justify-between mb-4">
            <div className="flex flex-col  items-start mb-4">
              <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Nuke PXE</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                This will erase all data in the PXE for the current network, which is useful when{" "}
                <br /> PXE database doesn't seem to work well, e.g. accounts/contracts/notes not
                found.
              </p>
              {error && <div className="text-red-500 text-sm mt-2">!!! {error}</div>}
            </div>
            <div className="flex items-center justify-between mt-2">
              <button
                onClick={handleNukePXE}
                className="p-2 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors focus:outline-none focus:ring-2 focus:ring-red-500 relative overflow-hidden"
                aria-label="Nuke PXE"
                disabled={loading}
              >
                <img src={nukePXEImage} alt="nuke-pxe" className="w-16 h-16 object-contain" />
                {loading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-50 rounded-md animate-pulse">
                    {/* Radiation symbol */}
                    <div
                      className="absolute w-full h-full animate-spin"
                      style={{ animationDuration: "3s" }}
                    >
                      <div className="w-full h-full border-4 border-yellow-500 rounded-full opacity-50"></div>
                      <div className="absolute top-0 left-1/2 h-1/2 w-1 bg-yellow-500 -translate-x-1/2"></div>
                      <div className="absolute top-1/2 left-1/2 h-1/2 w-1 bg-yellow-500 origin-top rotate-120 -translate-x-1/2"></div>
                      <div className="absolute top-1/2 left-1/2 h-1/2 w-1 bg-yellow-500 origin-top -rotate-120 -translate-x-1/2"></div>
                    </div>

                    {/* Ripple effects */}
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div className="absolute w-10 h-10 rounded-full bg-red-500 opacity-0 animate-ping"></div>
                      <div
                        className="absolute w-12 h-12 rounded-full bg-yellow-500 opacity-0 animate-ping"
                        style={{ animationDelay: "0.5s" }}
                      ></div>
                      <div
                        className="absolute w-14 h-14 rounded-full bg-orange-500 opacity-0 animate-ping"
                        style={{ animationDelay: "1s" }}
                      ></div>
                    </div>

                    {/* Countdown text with shake effect */}
                    <span
                      className="text-white font-bold text-3xl z-10 animate-bounce"
                      style={{
                        textShadow: "0 0 10px #ff0000, 0 0 20px #ff0000",
                        animationDuration: "0.3s",
                      }}
                    >
                      {countdown}
                    </span>

                    {/* Warning stripes */}
                    <div className="absolute bottom-0 left-0 right-0 h-2 bg-yellow-500 animate-pulse"></div>
                    <div className="absolute top-0 left-0 right-0 h-2 bg-yellow-500 animate-pulse"></div>
                  </div>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
