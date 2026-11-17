import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useRef, useState, type ReactNode } from "react"
import {
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Backdrop,
  color,
  Divider,
  IdentityChip,
  layer,
  layout,
  MenuItem,
  RoundButton,
  size,
  space,
  TabBar,
  TopBar,
  useTabBarHeight,
  type TabBarItem,
} from "@obsidion/mobile-ds"
import type { Person } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { TagSearch } from "../TagSearch/TagSearch"
import { copy } from "./Shell.copy"

/** The pages the app shows. Contacts is Send's, as on the web, so it marks Send in the tab bar. */
export type Tab = "home" | "request" | "send" | "deposit" | "activity" | "contacts"

const marked = (tab: Tab): Tab => (tab === "contacts" ? "send" : tab)

/** The tab bar: every page but Deposit and Activity, which Home and the menu open. */
const TABS: readonly TabBarItem<Tab>[] = [
  { name: "home", icon: "home", label: copy.nav.home },
  { name: "request", icon: "payments-arrows", label: copy.nav.request },
  { name: "send", icon: "send", label: copy.nav.send },
]

const MENU: readonly TabBarItem<Tab>[] = [
  ...TABS,
  { name: "deposit", icon: "arrow-down-circle", label: copy.nav.deposit },
  { name: "activity", icon: "history-clock", label: copy.nav.activity },
]

interface Props {
  engine: EngineClient
  account: EngineAccount
  tab: Tab
  onTab(tab: Tab): void
  /** Opens someone the top bar's search found. */
  onOpen(person: Person): void
  /** Opens Contacts. */
  onContacts(): void
  signingOut: boolean
  /** Why the page could not be asked to sign out. */
  signOutFailure?: EngineFailure
  onSignOut(): void
  children: ReactNode
  /** A sheet over the page. */
  sheet?: ReactNode
  /** Called once per page length as the page nears its end, so a long list can show more. */
  onEnd?(): void
  /** The page has its own head, as Contacts does, so the top bar and the tab bar step aside. */
  bare?: boolean
  /** The page keeps its end in view as it grows, as a chat does. */
  toEnd?: boolean
}

/** The web wallet's phone shell: the top bar, the page, and the tab bar. */
export function Shell({
  engine,
  account,
  tab,
  onTab,
  onOpen,
  onContacts,
  signingOut,
  signOutFailure,
  onSignOut,
  children,
  sheet,
  onEnd,
  bare,
  toEnd,
}: Props) {
  const insets = useSafeAreaInsets()
  const endedAt = useRef(0)
  const scroll = useRef<ScrollViewInstance>(null)
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const tabBarHeight = useTabBarHeight()
  const go = (next: Tab) => {
    setMenu(false)
    onTab(next)
  }
  const openMenu = () => {
    Keyboard.dismiss()
    setMenu(true)
  }
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)
  const confirmSignOut = () => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    Alert.alert(copy.logOutConfirm.title, undefined, [
      { text: copy.logOutConfirm.cancel, style: "cancel", onPress: answered },
      {
        text: copy.logOut,
        style: "destructive",
        onPress: () => {
          answered()
          onSignOut()
        },
      },
    ])
  }
  return (
    <View style={styles.screen}>
      <Backdrop kind="shell" />
      <ScrollView
        ref={scroll}
        style={styles.page}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEventThrottle={16}
        onContentSizeChange={(_, height) => {
          // A shorter page, such as another tab or filter, starts the paging over.
          if (height < endedAt.current) endedAt.current = 0
          if (toEnd) scroll.current?.scrollToEnd({ animated: false })
        }}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
          setScrolled(contentOffset.y > 8)
          // Within a screen of the end, once per length: the rows it adds move the end away.
          const near = contentOffset.y + 2 * layoutMeasurement.height >= contentSize.height
          if (!onEnd || !near || endedAt.current === contentSize.height) return
          endedAt.current = contentSize.height
          onEnd()
        }}
        contentContainerStyle={[
          styles.pageBody,
          bare
            ? { paddingTop: insets.top + space[16], paddingBottom: insets.bottom + space[24] }
            : {
                paddingTop: insets.top + layout.pageInset,
                paddingBottom: tabBarHeight + space[24],
              },
        ]}
      >
        {children}
      </ScrollView>
      {searching && (
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityElementsHidden
          importantForAccessibility="no"
          onPress={() => Keyboard.dismiss()}
        />
      )}
      {!bare && (
        <>
          <TopBar scrolled={scrolled}>
            <TagSearch
              engine={engine}
              contacts={account.contacts?.all ?? []}
              ownTag={account.tag}
              onOpen={onOpen}
              onAll={onContacts}
              onFocusChange={setSearching}
            />
            <RoundButton
              big
              icon="menu"
              iconSize={size.menuIcon}
              label={copy.openMenu}
              onPress={openMenu}
            />
          </TopBar>
          <TabBar tabs={TABS} activeTab={marked(tab)} onTabChange={go} label={copy.quickNav} />
        </>
      )}
      {sheet}
      {menu && (
        <Menu
          account={account}
          tab={tab}
          onTab={go}
          signingOut={signingOut}
          failure={signOutFailure}
          onSignOut={confirmSignOut}
          // Signing out keeps the menu up: nothing else may start while the page wipes the account.
          onClose={() => !signingOut && setMenu(false)}
        />
      )}
    </View>
  )
}

/** The phone menu: who is signed in, the pages, and log out. */
function Menu({
  account,
  tab,
  onTab,
  signingOut,
  failure,
  onSignOut,
  onClose,
}: {
  account: EngineAccount
  tab: Tab
  onTab(tab: Tab): void
  signingOut: boolean
  failure?: EngineFailure
  onSignOut(): void
  onClose(): void
}) {
  const insets = useSafeAreaInsets()
  const name = account.tag ? `@${account.tag}` : `${account.address.slice(0, 10)}…`
  return (
    <View
      style={[styles.menu, { paddingTop: insets.top + space[16] }]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
    >
      <View style={styles.menuHead}>
        <IdentityChip
          name={name}
          domain={account.tag ? copy.domain : copy.noName}
          codeLabel={copy.receiveCode}
          nameLabel={fill(copy.home, {
            identity: account.tag ? `${name}${copy.domain}` : `${name} ${copy.noName}`,
          })}
          disabled={signingOut}
          onCode={() => onTab("request")}
          onName={() => onTab("home")}
        />
        <RoundButton
          big
          icon="x"
          iconSize={size.menuCloseIcon}
          label={copy.closeMenu}
          disabled={signingOut}
          onPress={onClose}
        />
      </View>
      <Divider />
      {MENU.map((item) => (
        <MenuItem
          key={item.name}
          icon={item.icon}
          label={item.label}
          active={item.name === marked(tab)}
          disabled={signingOut}
          onPress={() => onTab(item.name)}
        />
      ))}
      <Divider />
      <MenuItem icon="logout" label={copy.logOut} busy={signingOut} onPress={onSignOut} />
      {failure && <FailureMessage failure={failure} style={styles.menuFailure} />}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  page: { flex: 1 },
  pageBody: { flexGrow: 1, paddingHorizontal: space[24], gap: space[24] },
  menu: {
    ...StyleSheet.absoluteFill,
    zIndex: layer.overlay,
    paddingHorizontal: space[40],
    gap: space[16],
    backgroundColor: color.menu,
  },
  menuHead: { flexDirection: "row", alignItems: "center", gap: space[12] },
  menuFailure: { paddingHorizontal: space[16] },
})
