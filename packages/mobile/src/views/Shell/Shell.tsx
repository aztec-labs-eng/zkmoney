import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  Alert,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from "react-native"
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Divider,
  type IconName,
  IdentityChip,
  layer,
  layout,
  MenuItem,
  radius,
  RoundButton,
  Sheet,
  size,
  space,
  TabBar,
  type TabBarItem,
  themedStyles,
  TopBar,
} from "@obsidion/mobile-ds"
import type { Person } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { TagSearch } from "../TagSearch/TagSearch"
import { copy } from "./Shell.copy"

/** The pages the app shows. Contacts is Send's, as on the web, so it marks Send in the tab bar. */
export type Tab = "home" | "request" | "send" | "activity" | "contacts"

const marked = (tab: Tab): Tab => (tab === "contacts" ? "send" : tab)

type BarTab = "home" | "request" | "send"

/** The tab that holds a page: Activity, which Home's card and the menu open, is Home's. */
const holder = (tab: Tab): BarTab =>
  tab === "contacts" ? "send" : tab === "activity" ? "home" : tab

/** The tab bar: every page but Activity. */
const TABS: readonly TabBarItem<BarTab>[] = [
  { name: "home", icon: "home", label: copy.nav.home },
  { name: "request", icon: "arrow-down-left", label: copy.nav.request },
  { name: "send", icon: "arrow-up-right", label: copy.nav.send },
]

const MENU: readonly { name: Tab; icon: IconName; label: string }[] = [
  ...TABS,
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
  /**
   * The page each tab holds: the open page in the tab that holds it, and each other tab's own page, which it keeps
   * from the first time it opens. The open tab's page gives way to someone's page while it is `over`.
   */
  children(page: Tab, over: boolean): ReactNode
  /** A sheet over the page. */
  sheet?: ReactNode
  /** Called once per page length as the page nears its end, so a long list can show more. */
  onEnd?(): void
  /** The page has its own head, as Contacts does, so the top bar and the tab bar step aside. */
  bare?: boolean
  /** The page keeps its end in view as it grows or the keyboard narrows it, as a chat does. */
  toEnd?: boolean
}

/** The phone shell: the top bar, and the tab bar with the pages its tabs hold. */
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
  const styles = useStyles()
  const open = holder(tab)
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const [scrolled, setScrolled] = useState<Partial<Record<BarTab, boolean>>>({})
  // A tab's page mounts when the tab first opens, so Requests makes no link before it shows.
  const [opened, setOpened] = useState<ReadonlySet<BarTab>>(() => new Set([open]))
  if (!opened.has(open)) setOpened(new Set(opened).add(open))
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
      <TabBar<BarTab> tabs={TABS} activeTab={open} onTabChange={go} hidden={bare}>
        {(holds) =>
          opened.has(holds) && (
            <>
              <Page
                bare={holds === open && !!bare}
                onEnd={holds === open ? onEnd : undefined}
                toEnd={holds === open && !!toEnd}
                onScrolled={(on) =>
                  setScrolled((all) => (all[holds] === on ? all : { ...all, [holds]: on }))
                }
              >
                {children(holds === open ? tab : holds, holds === open)}
              </Page>
              {holds === open && searching && (
                <Pressable
                  style={StyleSheet.absoluteFill}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  onPress={() => Keyboard.dismiss()}
                />
              )}
            </>
          )
        }
      </TabBar>
      {!bare && (
        <TopBar scrolled={!!scrolled[open]}>
          <RoundButton
            big
            tone="brand"
            icon="person"
            iconSize={size.menuIcon}
            label={copy.openMenu}
            onPress={openMenu}
          />
          <TagSearch
            engine={engine}
            contacts={account.contacts?.all ?? []}
            ownTag={account.tag}
            onOpen={onOpen}
            onAll={onContacts}
            onFocusChange={setSearching}
          />
        </TopBar>
      )}
      <Sheet.Presence>{sheet}</Sheet.Presence>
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

/** A tab's page, scrolling under the top bar and the tab bar, whose safe area counts the tab bar. */
function Page({
  bare,
  onEnd,
  toEnd,
  onScrolled,
  children,
}: {
  bare: boolean
  onEnd?(): void
  toEnd: boolean
  onScrolled(scrolled: boolean): void
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const keyboard = useAndroidKeyboardOverlap()
  const endedAt = useRef(0)
  const scroll = useRef<ScrollViewInstance>(null)
  return (
    <ScrollView
      ref={scroll}
      style={[styles.page, { marginBottom: keyboard }]}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      onLayout={() => {
        if (toEnd) scroll.current?.scrollToEnd({ animated: false })
      }}
      onContentSizeChange={(_, height) => {
        // A shorter page, such as another page or filter, starts the paging over.
        if (height < endedAt.current) endedAt.current = 0
        if (toEnd) scroll.current?.scrollToEnd({ animated: false })
      }}
      onScroll={(e) => {
        const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
        onScrolled(contentOffset.y > 8)
        // Within a screen of the end, once per length: the rows it adds move the end away.
        const near = contentOffset.y + 2 * layoutMeasurement.height >= contentSize.height
        if (!onEnd || !near || endedAt.current === contentSize.height) return
        endedAt.current = contentSize.height
        onEnd()
      }}
      contentContainerStyle={[
        styles.pageBody,
        {
          paddingTop: insets.top + (bare ? space[16] : layout.pageInset),
          paddingBottom: insets.bottom + space[24],
        },
      ]}
    >
      {children}
    </ScrollView>
  )
}

/**
 * How far the keyboard reaches up over the page on Android, where it neither resizes the page nor
 * insets the page's ScrollView, so the page has to end above it. The page's frame is its tab's, which
 * ends at the tab bar, or at the navigation bar while the bar is hidden.
 */
function useAndroidKeyboardOverlap() {
  const frame = useSafeAreaFrame()
  const [top, setTop] = useState<number>()
  useEffect(() => {
    if (Platform.OS !== "android") return
    const shown = Keyboard.addListener("keyboardDidShow", (e) => setTop(e.endCoordinates.screenY))
    const hidden = Keyboard.addListener("keyboardDidHide", () => setTop(undefined))
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])
  return top === undefined ? 0 : Math.max(0, frame.y + frame.height - top)
}

/** The menu, dropped from its button: who is signed in, the pages, and log out. */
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
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const name = account.tag ? `@${account.tag}` : `${account.address.slice(0, 10)}…`
  return (
    <View style={styles.menuLayer} accessibilityViewIsModal onAccessibilityEscape={onClose}>
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={copy.closeMenu}
        onPress={onClose}
      />
      <View
        style={[
          styles.menu,
          { top: insets.top + layout.topBarInset + size.iconButton + space[10] },
        ]}
      >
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
    </View>
  )
}

const useStyles = themedStyles(({ color, shadow }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  page: { flex: 1 },
  pageBody: { flexGrow: 1, paddingHorizontal: layout.pageSide, gap: space[24] },
  menuLayer: { ...StyleSheet.absoluteFill, zIndex: layer.overlay },
  menu: {
    position: "absolute",
    left: layout.topBarInset,
    width: size.menu,
    gap: space[4],
    padding: space[8],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.menuRim,
    backgroundColor: color.menu,
    boxShadow: shadow.float,
  },
  menuFailure: { padding: space[12] },
}))
