import { obsidionLogoDark3 } from "@obsidion/front-core"

export function UnlockWithPasskey({ opened }: { opened: boolean }) {
  if (!opened) return null

  // TODO: should show password is incorrect when decryption fails.
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[500px] rounded-lg bg-white dark:bg-gray-800 p-10 text-white shadow-xl">
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <img src={obsidionLogoDark3} alt="Obsidion Logo" className="w-6 h-6" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Unlock with Passkey
            </h3>
          </div>

          <p className="text-sm text-gray-600 dark:text-gray-400">
            Authenticate with TouchID or Password to continue.
          </p>
        </div>
      </div>
    </div>
  )
}
