import { Alert } from "react-native"
import { TagService } from "@obsidion/front-core"
import { SecureKeys } from "@obsidion/react-native-keys"
import { Fr } from "@aztec/foundation/curves/bn254"
import { signTagUpdate } from "./tagAuth"
import { ENS_GATEWAY_URL } from "@/config"

/**
 * Shows an Alert.prompt (iOS-only) to let the user edit their tag.
 * On success, calls tagService.updateTag with a Schnorr-signed request.
 * Returns a promise that resolves when the prompt is dismissed.
 */
export async function promptEditTag(
  currentTag: string,
  l2Address: string,
): Promise<void> {
  return new Promise((resolve) => {
    Alert.prompt(
      "Edit Your Tag",
      `Current tag: @${currentTag}.zk.money\nEnter new tag:`,
      async (newTag) => {
        if (!newTag || newTag.trim() === "") {
          resolve()
          return
        }
        try {
          const hex = await SecureKeys.loadMasterSecret()
          const secretKey = Fr.fromString(hex)
          const normalized = newTag.trim().toLowerCase()
          const { signature } = await signTagUpdate(
            secretKey,
            currentTag,
            normalized,
            l2Address,
          )

          const tagService = new TagService(ENS_GATEWAY_URL)
          await tagService.updateTag(currentTag, normalized, l2Address, signature)

          Alert.alert("Success", `Tag updated to @${normalized}.zk.money`)
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Update failed"
          Alert.alert("Error", msg)
        }
        resolve()
      },
      "plain-text",
      "",
    )
  })
}
