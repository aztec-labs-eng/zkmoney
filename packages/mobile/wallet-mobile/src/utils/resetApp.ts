import { Alert, DevSettings } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { SecureKeys, SecureGrumpkinKey } from "@obsidion/react-native-keys"

import { deleteXmtpArchiveFromICloud } from "../backend/xmtp/xmtpArchiveServiceWiring"

export function resetApp() {
  Alert.alert("Reset App", "Clear all data and restart? This will delete your account.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Reset",
      style: "destructive",
      onPress: async () => {
        try {
          // R15: delete the iCloud archive (the whole Backups/ dir by container
          // path — no master secret needed, so no biometric prompt and no
          // orphaning). Best-effort: warn if iCloud is unreachable, then proceed.
          try {
            const result = await deleteXmtpArchiveFromICloud()
            if (result === "deleted") console.log("[Reset] Deleted XMTP iCloud archive")
            else console.warn(`[Reset] XMTP iCloud archive may remain (${result})`)
          } catch (e) {
            console.warn("[Reset] XMTP iCloud archive deletion failed:", e)
          }
          await AsyncStorage.clear()
          try {
            await SecureKeys.deleteMasterSecret()
          } catch {}
          try {
            await SecureGrumpkinKey.deleteGrumpkinKey()
          } catch {}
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
          DevSettings.reload()
        } catch (err) {
          Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
        }
      },
    },
  ])
}
