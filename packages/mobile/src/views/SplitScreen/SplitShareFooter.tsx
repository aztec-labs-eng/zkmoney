import type { EngineSplitPage } from "@obsidion/mobile-engine/protocol"
import { Platform, Share, StyleSheet, View } from "react-native"
import { Button, QrCard, space } from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { codeWords } from "@obsidion/wallet-features/splits/shareWords"
import { useCopy } from "../../hooks/useCopy"
import { CodeAction, FullScreenCode } from "../FullScreenCode/FullScreenCode"

interface Props {
  page: EngineSplitPage
  onCancel(): void
}

/** The active split's QR code, native share button, Cancel button, and Copy link button. */
export function SplitShareFooter({ page, onCancel }: Props) {
  const { copied, copyText } = useCopy()
  const code = codeWords(page.each, page.hasWays)
  const url = page.url
  const onShare = async () => {
    if (!url) return
    try {
      const title = page.note || copy.shareTitle
      // Android drops `url`, so there the link goes in the message.
      await Share.share(
        Platform.OS === "ios" ? { message: title, url } : { message: `${title}\n${url}` },
      )
    } catch {
      // The sheet could not open: Copy link and the code are still there.
    }
  }
  return (
    <>
      <QrCard
        value={url}
        busy={!url}
        label={code.title}
        title={code.title}
        lead={code.body}
        action={
          <View style={styles.actions}>
            <FullScreenCode value={url} label={code.title} />
            <CodeAction
              icon="share-forward"
              label={copy.share}
              disabled={!url}
              onPress={() => void onShare()}
            />
          </View>
        }
      />
      <View style={styles.foot}>
        <View style={styles.buttons}>
          <View style={styles.half}>
            <Button
              buttonStyle="secondary"
              title={copy.cancel}
              isDisabled={page.busy}
              onPress={onCancel}
            />
          </View>
          <View style={styles.half}>
            <Button
              icon={copied ? "check" : "copy"}
              title={copied ? copy.copied : copy.copyLink}
              isDisabled={!url}
              onPress={() => url && void copyText(url, url)}
            />
          </View>
        </View>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: space[16] },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
