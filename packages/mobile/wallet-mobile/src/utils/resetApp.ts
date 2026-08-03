import { Alert, DevSettings } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  SecureKeys,
  SecureGrumpkinKey,
  SecurePasskeyIdentityMap,
} from "@obsidion/react-native-keys"
import * as Updates from "expo-updates"
import { configService } from "../platform/config/configService"
import { logger } from "@/utils/logger"

/**
 * Restart the app after a data wipe. `DevSettings.reload()` only works in
 * Debug builds — in a Release binary it's a no-op, which would leave the
 * just-wiped app sitting on stale in-memory state. `Updates.reloadAsync()`
 * reloads the embedded bundle in Release (and Debug) builds, so we prefer it
 * and fall back to `DevSettings.reload()` if it's unavailable (e.g. when
 * expo-updates isn't enabled in the current dev client).
 */
async function reloadApp() {
  try {
    await Updates.reloadAsync()
  } catch (err) {
    logger.warn("[Reset] Updates.reloadAsync() failed, falling back to DevSettings:", err)
    DevSettings.reload()
  }
}

/**
 * Wipe all local wallet data and restart. Defaults to the destructive
 * "Reset App" framing used by shake-to-reset and the boot-error screen.
 *
 * The Profile screen surfaces this same machinery as a **Log out** button:
 * the wipe deliberately preserves the passkey identity map and the iOS
 * passkey itself, so the user can sign back in with the same passkey (the
 * MSK is re-derived from the passkey PRF on next login). Pass `opts` to
 * relabel the confirmation alert for that "log out" framing.
 *
 * `wipeIdentityMap: true` turns this into a **full reset** that also deletes
 * the passkey identity map (the synced-Keychain user-tag map). That map is the
 * only breadcrumb linking a passkey back to its @tag, so wiping it can cost
 * access to previously claimed tags — the caller must warn accordingly. It
 * does NOT delete the iOS passkey credential itself (system-managed).
 */
export function resetApp(opts?: {
  title?: string
  message?: string
  confirmLabel?: string
  wipeIdentityMap?: boolean
}) {
  const title = opts?.title ?? "Reset App"
  const message = opts?.message ?? "Clear all data and restart? This will delete your account."
  const confirmLabel = opts?.confirmLabel ?? "Reset"
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    {
      text: confirmLabel,
      style: "destructive",
      onPress: async () => {
        try {
          await AsyncStorage.clear()
          try {
            await SecureKeys.deleteMasterSecret()
          } catch {}
          try {
            await SecureGrumpkinKey.deleteGrumpkinKey()
          } catch {}
          // Full reset only: also wipe the passkey identity map (user-tag map).
          // Omitted by the default reset / Log out so the passkey stays usable.
          if (opts?.wipeIdentityMap) {
            try {
              await SecurePasskeyIdentityMap.deletePasskeyIdentityMap()
            } catch {}
          }
          // Wipe PXE SQLite databases by deleting files directly
          // (opening a second connection while PXE is alive causes SIGABRT).
          // Covers every generation×network prefix plus the legacy unprefixed
          // names from before generation keying.
          try {
            const RNFS = require("react-native-fs")
            const { GENERATIONS } = require("@obsidion/core/constants")
            const dbDir = RNFS.LibraryDirectoryPath
            const networks = ["sandbox", "testnet", "mainnet"]
            const prefixes = networks.flatMap((net) => [
              net, // legacy unprefixed store
              ...GENERATIONS.map((g: { version: number }) => `v${g.version}_${net}`),
            ])
            for (const prefix of prefixes) {
              const dbName = `${prefix}_pxe_data`
              for (const suffix of ["", "-wal", "-shm"]) {
                const path = `${dbDir}/${dbName}${suffix}`
                try {
                  if (await RNFS.exists(path)) {
                    await RNFS.unlink(path)
                  }
                } catch {}
              }
              logger.log(`[Reset] Deleted PXE store files: ${dbName}`)
            }
          } catch (e) {
            logger.warn("[Reset] Failed to wipe PXE stores:", e)
          }
          // Config sqlite: clear through the live service connection. Deleting
          // the file while the adapter's connection is open risks the same
          // SIGABRT as a second PXE connection.
          try {
            await configService.reset()
          } catch (e) {
            logger.warn("[Reset] Failed to clear config store:", e)
          }
          logger.log("[Reset] All data cleared, reloading...")
          await reloadApp()
        } catch (err) {
          Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
        }
      },
    },
  ])
}
