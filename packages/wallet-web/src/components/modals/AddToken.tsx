import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/kernel"
interface AddTokenModalProps {
  opened: boolean
  onClose: () => void
  onSave: (address: string, name: string, symbol: string, decimals: number) => Promise<void>
}

export function AddTokenModal(
  { opened, onClose, onSave }: AddTokenModalProps = {
    opened: false,
    onClose: () => {},
    onSave: async () => {},
  },
) {
  const [address, setAddress] = useState("")
  const [name, setName] = useState("")
  const [symbol, setSymbol] = useState("")
  const [decimals, setDecimals] = useState<number>(DEFAULT_DECIMALS)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<boolean>(false)

  useEffect(() => {
    if (success === true) {
      setTimeout(() => {
        setSuccess(false)
        setAddress("")
        setName("")
        setSymbol("")
        setDecimals(DEFAULT_DECIMALS)
        onClose()
      }, 2000)
    }
  }, [success])

  if (!opened) return null

  const handleSubmit = async (e: React.FormEvent) => {
    setSuccess(false)
    setError(null)
    setLoading(true)
    e.preventDefault()
    try {
      await onSave(address, name, symbol, decimals)
      setSuccess(true)
    } catch (error: any) {
      setError(error.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Add Token</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="address"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Address <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="address"
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="name"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Name <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="symbol"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Symbol <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="symbol"
              type="text"
              required
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="decimals"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Decimals <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="decimals"
              type="number"
              required
              min="0"
              max={DEFAULT_DECIMALS}
              value={decimals}
              onChange={(e) => setDecimals(parseInt(e.target.value))}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className={`mt-6 flex justify-end items-center space-x-4 ${loading ? "mr-6" : ""}`}>
            {success !== true && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
              >
                Cancel
              </button>
            )}
            {loading ? (
              <div className="w-4 h-4 p-2 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
            ) : success === true ? (
              <p className="text-green-400">Token Successfully Added!</p>
            ) : (
              <button
                type="submit"
                className="rounded-lg bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
              >
                Add Token
              </button>
            )}
          </div>
          {error && <p className="text-red-500 text-right">{error}</p>}
        </form>
      </div>
    </div>
  )
}
