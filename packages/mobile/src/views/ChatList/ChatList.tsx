import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Fragment, useRef, type ReactNode } from "react"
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

/** A payment's pill and ticks, as the web's chat draws a transfer's. */
const bubbleOf = ({ side, state }: ChatLine) =>
  state === "failed"
    ? ({ icon: "reply-slash", tone: "error", struck: true, tick: "none" } as const)
    : state === "pending"
    ? ({ icon: "clock-outline", tone: "plain", tick: "sent" } as const)
    : ({ icon: side === "right" ? "forward" : "reply", tone: "plain", tick: "mined" } as const)

/** The payments on a wallet page, as chat bubbles under their days, in a `ChatScroll`. */
export function ChatList({ chat, me, them, onOpen }: Props) {
  return (
    <ChatScroll empty={chat.length === 0}>
      {chat.length === 0 && (
        <EmptyState icon="history-clock" title={copy.empty.title} body={copy.empty.body} />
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
            {...bubbleOf(line)}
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
    </ChatScroll>
  )
}

/**
 * A chat's bubbles on a contact or wallet page. It fills the space between the page's head and its
 * buttons, scrolls on its own, and keeps the latest bubble in view. With no bubbles (`empty`), its
 * empty state shows from the top. Android runs a scroll before the layout that asked for it reaches
 * the screen, so the scroll waits a frame. `over`, such as a toast, floats at the top of the chat,
 * so the bubbles stay where they are as it comes and goes.
 */
export function ChatScroll({
  empty,
  over,
  children,
}: {
  empty: boolean
  over?: ReactNode
  children: ReactNode
}) {
  const scroll = useRef<ScrollViewInstance>(null)
  const { color } = usePalette()
  const toEnd = () => {
    if (!empty) requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }))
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
        {children}
      </ScrollView>
      {fade("top")}
      {fade("bottom")}
      {over && (
        <View pointerEvents="none" style={styles.over}>
          {over}
        </View>
      )}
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
  over: { position: "absolute", top: space[24], left: 0, right: 0, alignItems: "center" },
})
