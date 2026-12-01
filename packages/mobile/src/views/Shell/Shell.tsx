import type { ActivityItem, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import notificationsCopy from "@obsidion/wallet-features/notifications/notifications.copy"
import type { SearchAction } from "@obsidion/wallet-features/search/search"
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import {
  Alert,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native"
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Avatar,
  Backdrop,
  BrandTile,
  layer,
  layout,
  MenuItem,
  PageStack,
  Pill,
  radius,
  RoundButton,
  Sheet,
  size,
  space,
  TabBar,
  type TabBarItem,
  themedStyles,
  TopBar,
  usePageSides,
} from "@obsidion/mobile-ds"
import type { Person } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { unreadCount } from "../../logic/notifications/notifications"
import type { Reports } from "../../logic/report/report"
import type { LogOutStops } from "../../logic/signOut/signOut"
import type { BarTab, Page, Tab } from "../../logic/stack/stack"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import type { PayTo } from "../PaySheet/PaySheet"
import { UniversalSearch } from "../UniversalSearch/UniversalSearch"
import { copy } from "./Shell.copy"

/**
 * A page with its own head, as Receive, Send, Contacts, Settings and Notifications have, so the top
 * bar and the tab bar step aside.
 */
const bare = (page: Page) =>
  page === "notifications" ||
  page === "request" ||
  page === "deposit" ||
  page === "send" ||
  page === "withdraw" ||
  page === "contacts" ||
  page === "settings"

const NONE: readonly never[] = []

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
  account?: WalletAccount
  /** The open tab's pages, its own page first and the open page last. */
  pages: readonly [BarTab, ...Page[]]
  onTab(tab: Tab): void
  /** Opens someone the top bar's search found. */
  onOpen(person: Person): void
  /** Opens Send with a tag in its search, for a pasted pay link. */
  onSend(tag: string): void
  /** Opens the pay sheet for a send typed into the search. */
  onPay(to: PayTo): void
  /** Opens Receive for a request typed into the search. */
  onRequest(amount: string): void
  /** Opens an activity item the search found. */
  onDetail(item: ActivityItem): void
  /** Opens a page the search found. */
  onAction(action: SearchAction): void
  /** Opens the scanner. */
  onScan(): void
  /** Opens the bell's page. */
  onNotifications(): void
  /** A swipe from the left edge can take the open page back, on iOS. */
  swipeBack: boolean
  /** iOS took the open page away at the end of a swipe. */
  onSwipedBack(): void
  signingOut: boolean
  /** Why the page could not be asked to sign out. */
  signOutFailure?: EngineFailure
  onSignOut(): void
  /** The payment a log out would stop, which Log out names and waits for. */
  logOutStops?: LogOutStops
  /** The last @tag used on the phone, whose avatar the menu's button shows on the way in. */
  remembered?: string
  /** Present for a guest, who has no account: the account button logs in. */
  onLogIn?(): void
  /** Present while the demo runs: each page wears a Demo pill, and the menu offers to leave. */
  onLeaveDemo?(): void
  /** The menu is open. The app holds it, so Android's back key can close it before the page under it. */
  menu: boolean
  onMenu(open: boolean): void
  /**
   * A page: the open tab's pages, and each other tab's own page, which it keeps from the first time it opens. A page
   * stays while the pages opened over it are open.
   */
  children(page: Page): ReactNode
  /** A sheet over the page. */
  sheet?: ReactNode
  /** Called once per page length as the open page nears its end, so a long list can show more. */
  onEnd?(): void
}

/**
 * The phone shell: the top bar, and the tab bar with the pages its tabs hold. The menu's button is
 * the account's avatar.
 */
export function Shell({
  engine,
  account,
  pages,
  onTab,
  onOpen,
  onSend,
  onPay,
  onRequest,
  onDetail,
  onAction,
  onScan,
  onNotifications,
  swipeBack,
  onSwipedBack,
  signingOut,
  signOutFailure,
  onSignOut,
  logOutStops,
  remembered,
  onLogIn,
  onLeaveDemo,
  menu,
  onMenu,
  children,
  sheet,
  onEnd,
}: Props) {
  const styles = useStyles()
  const open = pages[0]
  const top = pages[pages.length - 1]!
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
  const unread = unreadCount(account?.notifications)
  const confirmSignOut = () => {
    if (asking.current) return
    asking.current = true
    const answered = () => {
      asking.current = false
    }
    if (account?.registering) {
      Alert.alert(copy.logOutHeld.title, copy.logOutHeld.body(account.tag), [
        { text: copy.logOutHeld.ok, onPress: answered },
      ])
      return
    }
    if (logOutStops) {
      Alert.alert(copy.logOutWait.title, copy.logOutWait.body(logOutStops), [
        { text: copy.logOutWait.ok, onPress: answered },
      ])
      return
    }
    Alert.alert(
      account?.unregistered ? copy.logOutLost.title : copy.logOutConfirm.title,
      account?.unregistered ? copy.logOutLost.body(account.tag) : undefined,
      [
        { text: copy.logOutConfirm.cancel, style: "cancel", onPress: answered },
        {
          text: copy.logOut,
          style: "destructive",
          onPress: () => {
            answered()
            onSignOut()
          },
        },
      ],
    )
  }
  const topBar = (
    scroll: Animated.Value,
    searching: boolean,
    onSearching: (searching: boolean) => void,
  ) => (
    <TopBar scroll={scroll}>
      {searching ? null : !account ? (
        face ? (
          <Avatar name={face} size={size.iconButton} />
        ) : onLogIn ? (
          <RoundButton
            big
            tone="brand"
            icon="person"
            iconSize={size.menuIcon}
            label={copy.logIn}
            onPress={onLogIn}
          />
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
      <UniversalSearch
        key={account?.tag}
        engine={engine}
        contacts={account?.contacts?.all ?? NONE}
        l1Wallets={account?.contacts?.l1Wallets ?? NONE}
        recent={account?.contacts?.complete ? account.contacts.recent : undefined}
        activity={account?.activity?.items ?? NONE}
        ownTag={account?.tag}
        onOpen={onOpen}
        onSend={onSend}
        onPay={onPay}
        onRequest={onRequest}
        onDetail={onDetail}
        onAction={onAction}
        onOpenChange={onSearching}
        disabled={!account}
      />
      {!searching && (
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
      )}
      {!searching && (
        <RoundButton
          big
          icon="bell"
          iconSize={size.menuIcon}
          label={
            unread > 0
              ? `${notificationsCopy.bell.label}, ${fmt(notificationsCopy.panel.new, {
                  count: unread,
                })}`
              : notificationsCopy.bell.label
          }
          disabled={!account}
          dot={unread > 0}
          onPress={() => {
            Keyboard.dismiss()
            onNotifications()
          }}
        />
      )}
    </TopBar>
  )
  return (
    <View style={styles.screen}>
      <TabBar<BarTab> tabs={TABS} activeTab={open} onTabChange={go} hidden={bare(top)}>
        {(holds) =>
          opened.has(holds) && (
            <PageStack
              swipeBack={holds === open && swipeBack}
              onSwipedBack={onSwipedBack}
              pages={(holds === open ? pages : [holds]).map((page) => {
                const on = holds === open && page === top
                return {
                  key: page,
                  page: (
                    <Page
                      bare={bare(page)}
                      fixed={page === "person"}
                      demo={!!onLeaveDemo}
                      onEnd={on ? onEnd : undefined}
                      topBar={bare(page) ? undefined : topBar}
                    >
                      {children(page)}
                    </Page>
                  ),
                }
              })}
            />
          )
        }
      </TabBar>
      <Sheet.Presence>{sheet}</Sheet.Presence>
      {menu && account && (
        <Menu
          onSettings={() => go("settings")}
          signingOut={signingOut}
          failure={signOutFailure}
          reports={engine.reports}
          onSignOut={confirmSignOut}
          onLeaveDemo={onLeaveDemo}
          // Signing out keeps the menu up: nothing else may start while the page wipes the account.
          onClose={() => !signingOut && onMenu(false)}
        />
      )}
    </View>
  )
}

/**
 * A page in a tab's stack, scrolling under its top bar and the tab bar, whose safe area counts the tab bar, at the
 * bottom or in iPhone Duo's side rail. Its content stands at the page's sides, in a centered column on a wide window.
 * The top bar is the page's own, so it leaves with the page. A fixed page fills the screen, so a chat's head and Send
 * stay put while its own list scrolls. It scrolls itself only when its head and foot outgrow the screen, such as a
 * rename form over a small phone's keyboard. It opens on its head, and keeps its foot in view while the keyboard is up.
 */
function Page({
  bare,
  fixed,
  demo,
  onEnd,
  topBar,
  children,
}: {
  bare: boolean
  fixed: boolean
  /** The demo runs: the page opens with its pill. */
  demo: boolean
  onEnd?(): void
  topBar?(
    scroll: Animated.Value,
    searching: boolean,
    onSearching: (searching: boolean) => void,
  ): ReactNode
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const keyboard = useAndroidKeyboardOverlap()
  const scroll = useRef(new Animated.Value(0)).current
  const [searching, setSearching] = useState(false)
  const endedAt = useRef(0)
  const fixedScroll = useRef<ScrollViewInstance>(null)
  const toEnd = useFootInView(fixed, fixedScroll)
  const body = [
    styles.pageBody,
    {
      paddingTop: insets.top + (bare ? space[16] : layout.pageInset),
      paddingBottom: insets.bottom + space[24],
      paddingLeft: sides.left,
      paddingRight: sides.right,
    },
  ]
  // The search's panel covers the page.
  const hidden = {
    accessibilityElementsHidden: searching,
    importantForAccessibility: searching ? ("no-hide-descendants" as const) : ("auto" as const),
  }
  const content = (
    <>
      {demo && (
        <View style={styles.demo}>
          <Pill label={copy.demo} />
        </View>
      )}
      {children}
    </>
  )
  return (
    <>
      <Backdrop />
      {fixed ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          // The body's own bottom padding already clears the tab bar the keyboard covers.
          keyboardVerticalOffset={insets.bottom}
          {...hidden}
          style={[styles.page, { marginBottom: keyboard }]}
        >
          <ScrollView
            ref={fixedScroll}
            style={styles.page}
            contentContainerStyle={body}
            alwaysBounceVertical={false}
            keyboardShouldPersistTaps="handled"
            onLayout={toEnd}
            onContentSizeChange={toEnd}
          >
            {content}
          </ScrollView>
        </KeyboardAvoidingView>
      ) : (
        <Animated.ScrollView
          {...hidden}
          style={[styles.page, { marginBottom: keyboard }]}
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          scrollEventThrottle={16}
          onContentSizeChange={(_, height) => {
            // A shorter page, such as another page or filter, starts the paging over.
            if (height < endedAt.current) endedAt.current = 0
          }}
          // The top bar's fill follows the offset on the UI thread.
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scroll } } }], {
            useNativeDriver: true,
            listener: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
              // Within a screen of the end, once per length: the rows it adds move the end away.
              const near = contentOffset.y + 2 * layoutMeasurement.height >= contentSize.height
              if (!onEnd || !near || endedAt.current === contentSize.height) return
              endedAt.current = contentSize.height
              onEnd()
            },
          })}
          contentContainerStyle={body}
        >
          {content}
        </Animated.ScrollView>
      )}
      {searching && (
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityElementsHidden
          importantForAccessibility="no"
          onPress={() => Keyboard.dismiss()}
        />
      )}
      {topBar?.(scroll, searching, setSearching)}
    </>
  )
}

/**
 * Keeps a fixed page's foot in view while the keyboard is up, and only then. The returned scroll runs on the page's
 * layout and content changes. iOS tells that the keyboard is coming before the page makes room for it, then animates
 * the page to its new height, so the page also scrolls once the keyboard is up. Android runs a scroll before the
 * layout that asked for it reaches the screen, so each scroll waits a frame.
 */
function useFootInView(fixed: boolean, scroll: RefObject<ScrollViewInstance | null>) {
  const up = useRef(false)
  useEffect(() => {
    if (!fixed) return
    const ios = Platform.OS === "ios"
    const subscriptions = [
      Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => {
        up.current = true
      }),
      Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => {
        up.current = false
      }),
      Keyboard.addListener("keyboardDidShow", () => scrollToEnd(scroll)),
    ]
    return () => subscriptions.forEach((subscription) => subscription.remove())
  }, [fixed, scroll])
  return () => {
    if (up.current) scrollToEnd(scroll)
  }
}

const scrollToEnd = (scroll: RefObject<ScrollViewInstance | null>) =>
  requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }))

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

/**
 * The menu, dropped from its button: Settings and Log out. Log out keeps the account on the log-in
 * sheet, which removes it. The demo offers to leave it in place of Log out.
 */
function Menu({
  onSettings,
  signingOut,
  failure,
  reports,
  onSignOut,
  onLeaveDemo,
  onClose,
}: {
  onSettings(): void
  signingOut: boolean
  failure?: EngineFailure
  reports: Reports
  onSignOut(): void
  onLeaveDemo?(): void
  onClose(): void
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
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
          { top: insets.top + layout.topBarInset + size.iconButton + space[10], left: sides.left },
        ]}
      >
        <MenuItem
          icon="settings"
          label={copy.settings}
          disabled={signingOut}
          onPress={onSettings}
        />
        {onLeaveDemo ? (
          <MenuItem icon="logout" label={copy.leaveDemo} onPress={onLeaveDemo} />
        ) : (
          <>
            <MenuItem icon="logout" label={copy.logOut} busy={signingOut} onPress={onSignOut} />
            {failure && (
              <FailureMessage failure={failure} reports={reports} style={styles.menuFailure} />
            )}
          </>
        )}
      </View>
    </View>
  )
}

const useStyles = themedStyles(({ color, shadow }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  page: { flex: 1 },
  pageBody: { flexGrow: 1, gap: space[24] },
  demo: { alignItems: "center" },
  menuLayer: { ...StyleSheet.absoluteFill, zIndex: layer.overlay },
  menu: {
    position: "absolute",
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
