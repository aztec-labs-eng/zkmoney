import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Fragment, useRef } from "react"
import { ScrollView, StyleSheet, View, type ScrollViewInstance } from "react-native"
import { ChatBubble, EmptyState, space, Text, usePalette } from "@obsidion/mobile-ds"
import type { ChatLine } from "../../logic/contacts/contacts"
import { copy as contactsCopy } from "../../logic/contacts/contacts.copy"
import { copy } from "./ChatList.copy"

interface Props {
  chat: readonly ChatLine[]
  /** The avatars beside the account's bubbles and beside theirs. */
  me: { name: string }
  them: { name: string }
  /** Opens a payment's detail sheet. */
  onOpen(item: ActivityItem): void
}

/**
 * The payments on a contact or wallet page, as chat bubbles under their days. It fills the space
 * between the page's head and Send, scrolls on its own, and keeps the latest payment in view. With no
 * payments, its empty state shows from the top. Android runs a scroll before the layout that asked
 * for it reaches the screen, so the scroll waits a frame.
 */
export function ChatList({ chat, me, them, onOpen }: Props) {
  const scroll = useRef<ScrollViewInstance>(null)
  const { color } = usePalette()
  const toEnd = () => {
    if (chat.length > 0)
      requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }))
  }
  const fade = (to: "top" | "bottom") => (
    <View
      pointerEvents="none"
      style={[
        styles.fade,
        {
          [to]: 0,
          backgroundImage: `linear-gradient(to ${to}, ${color.canvas}00, ${color.canvas})`,
        },
      ]}
    />
  )
  return (
    <View style={styles.list}>
      <ScrollView
        ref={scroll}
        style={styles.scroll}
        contentContainerStyle={styles.chat}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        nestedScrollEnabled
        onLayout={toEnd}
        onContentSizeChange={toEnd}
      >
        {chat.length === 0 && (
          <EmptyState art="chat" title={copy.empty.title} body={copy.empty.body} />
        )}
        {chat.map((line, i) => (
          <Fragment key={line.item.id}>
            {chat[i - 1]?.day !== line.day && (
              <Text variant="captionMed" tone="secondary" align="center">
                {line.day}
              </Text>
            )}
            <ChatBubble
              side={line.side}
              state={line.state}
              label={line.label}
              amount={line.amount}
              memo={line.memo}
              time={line.time}
              avatar={line.side === "right" ? me : them}
              accessibilityLabel={contactsCopy.chat.open}
              onPress={() => onOpen(line.item)}
            />
          </Fragment>
        ))}
      </ScrollView>
      {fade("top")}
      {fade("bottom")}
    </View>
  )
}

// The list reaches into the gaps above and below it, where bubbles fade out as they scroll. On a
// page too short for it, it keeps only those gaps. Its height starts at nothing, so it takes the room
// the page leaves it: a fixed page can scroll, so the payments' own height would otherwise set it.
const styles = StyleSheet.create({
  list: { flex: 1, height: 0, minHeight: 2 * space[24], marginVertical: -space[24] },
  scroll: { flex: 1 },
  chat: { flexGrow: 1, gap: space[24], paddingVertical: space[24] },
  fade: { position: "absolute", left: 0, right: 0, height: space[24] },
})
