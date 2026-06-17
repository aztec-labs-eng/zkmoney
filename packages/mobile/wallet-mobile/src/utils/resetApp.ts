import { Alert, DevSettings } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  SecureKeys,
  SecureGrumpkinKey,
  SecurePasskeyIdentityMap,
} from "@obsidion/react-native-keys"
import * as Updates from "expo-updates"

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
    console.warn("[Reset] Updates.reloadAsync() failed, falling back to DevSettings:", err)
    DevSettings.reload()
  }
}

export function resetApp() {
  Alert.alert("Reset App", "Clear all data and restart? This will delete your account.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Reset",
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
          // Uncomment if you want to wipe the passkey identity map
          // when resetting the app
          // Warning: DO NOT include these lines in a release build
          // try {
          //   await SecurePasskeyIdentityMap.deletePasskeyIdentityMap()
          // } catch {}
          // Wipe PXE SQLite databases by deleting files directly
          // (opening a second connection while PXE is alive causes SIGABRT)
          try {
            const RNFS = require("react-native-fs")
            const dbDir = RNFS.LibraryDirectoryPath
            for (const prefix of ["sandbox", "testnet", "mainnet"]) {
              const dbName = `${prefix}_pxe_data`
              for (const suffix of ["", "-wal", "-shm"]) {
                const path = `${dbDir}/${dbName}${suffix}`
                try {
                  if (await RNFS.exists(path)) {
                    await RNFS.unlink(path)
                  }
                } catch {}
              }
              console.log(`[Reset] Deleted PXE store files: ${dbName}`)
            }
          } catch (e) {
            console.warn("[Reset] Failed to wipe PXE stores:", e)
          }
          console.log("[Reset] All data cleared, reloading...")
          await reloadApp()
        } catch (err) {
          Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
        }
      },
    },
  ])
}
