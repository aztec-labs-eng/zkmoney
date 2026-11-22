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
  Avatar,
  BrandTile,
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
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { TagSearch } from "../TagSearch/TagSearch"
import { copy } from "./Shell.copy"

/** The pages the app shows: each tab's own, and Receive, Send and Contacts, which open over Wallet. */
export type Tab = "wallet" | "activity" | "request" | "send" | "contacts"

type BarTab = "wallet" | "activity"

/** The tab that holds a page: Wallet holds the pages it opens. */
const holder = (tab: Tab): BarTab => (tab === "activity" ? "activity" : "wallet")

const TABS: readonly TabBarItem<BarTab>[] = [
  { name: "wallet", icon: "wallet", label: copy.nav.wallet },
  { name: "activity", icon: "history-clock", label: copy.nav.activity },
]

interface Props {
  engine: EngineClient
  /**
   * Absent on the way in, while Wallet draws before the account opens: the menu's button shows the
   * remembered account's avatar, or the brand tile on a first run, and the search takes no typing.
   */
  account?: EngineAccount
  tab: Tab
  onTab(tab: Tab): void
  /** Opens someone the top bar's search found. */
  onOpen(person: Person): void
  /** Opens Contacts. */
  onContacts(): void
  /** Opens the scanner. */
  onScan(): void
  signingOut: boolean
  /** Why the page could not be asked to sign out. */
  signOutFailure?: EngineFailure
  onSignOut(): void
  /** The @tag the phone remembers, which the menu offers to forget and the way in greets. */
  remembered?: string
  onForget(): void
  /** The menu is open. The app holds it, so Android's back key can close it before the page under it. */
  menu: boolean
  onMenu(open: boolean): void
  /**
   * The page each tab holds: the open page in the tab that holds it, and each other tab's own page, which it keeps
   * from the first time it opens. The open tab's page gives way to someone's page while it is `over`.
   */
  children(page: Tab, over: boolean): ReactNode
  /** A sheet over the page. */
  sheet?: ReactNode
  /** Called once per page length as the page nears its end, so a long list can show more. */
  onEnd?(): void
  /** The page has its own head, as Receive, Send and Contacts do, so the top bar and the tab bar step aside. */
  bare?: boolean
  /** The page keeps its end in view as it grows or the keyboard narrows it, as a chat does. */
  toEnd?: boolean
}

/**
 * The phone shell: the top bar, and the tab bar with the pages its tabs hold. The menu's button is
 * the account's avatar.
 */
export function Shell({
  engine,
  account,
  tab,
  onTab,
  onOpen,
  onContacts,
  onScan,
  signingOut,
  signOutFailure,
  onSignOut,
  remembered,
  onForget,
  menu,
  onMenu,
  children,
  sheet,
  onEnd,
  bare,
  toEnd,
}: Props) {
  const styles = useStyles()
  const open = holder(tab)
  const [searching, setSearching] = useState(false)
  const [scrolled, setScrolled] = useState<Partial<Record<BarTab, boolean>>>({})
  // A tab's page mounts when the tab first opens.
  const [opened, setOpened] = useState<ReadonlySet<BarTab>>(() => new Set([open]))
  if (!opened.has(open)) setOpened(new Set(opened).add(open))
  const go = (next: Tab) => {
    onMenu(false)
    onTab(next)
  }
  const openMenu = () => {
    Keyboard.dismiss()
    onMenu(true)
  }
  // One question at a time: a second tap before the first shows would ask twice.
  const asking = useRef(false)
  const face = account ? account.tag : remembered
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
          {!account ? (
            face ? (
              <Avatar name={face} size={size.iconButton} />
            ) : (
              <BrandTile size={size.iconButton} />
            )
          ) : face ? (
            <Avatar name={face} size={size.iconButton} label={copy.openMenu} onPress={openMenu} />
          ) : (
            <RoundButton
              big
              tone="brand"
              icon="person"
              iconSize={size.menuIcon}
              label={copy.openMenu}
              onPress={openMenu}
            />
          )}
          <TagSearch
            key={account?.tag}
            engine={engine}
            contacts={account?.contacts?.all ?? []}
            ownTag={account?.tag}
            onOpen={onOpen}
            onAll={onContacts}
            onFocusChange={setSearching}
            disabled={!account}
          />
          <RoundButton
            big
            icon="qr-code"
            iconSize={size.menuIcon}
            label={copy.scan}
            disabled={!account}
            onPress={() => {
              Keyboard.dismiss()
              onScan()
            }}
          />
        </TopBar>
      )}
      <Sheet.Presence>{sheet}</Sheet.Presence>
      {menu && account && (
        <Menu
          signingOut={signingOut}
          failure={signOutFailure}
          onSignOut={confirmSignOut}
          remembered={remembered}
          onForget={onForget}
          // Signing out keeps the menu up: nothing else may start while the page wipes the account.
          onClose={() => !signingOut && onMenu(false)}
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

/** The menu, dropped from its button: forget the remembered account, and log out. */
function Menu({
  signingOut,
  failure,
  onSignOut,
  remembered,
  onForget,
  onClose,
}: {
  signingOut: boolean
  failure?: EngineFailure
  onSignOut(): void
  remembered?: string
  onForget(): void
  onClose(): void
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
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
        {remembered && (
          <MenuItem
            icon="user-unfollow"
            label={copy.forget(remembered)}
            disabled={signingOut}
            onPress={onForget}
          />
        )}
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
