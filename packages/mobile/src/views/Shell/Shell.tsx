import type { ActivityItem, DepositToken, EngineInvestLine } from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import notificationsCopy from "@obsidion/wallet-features/notifications/notifications.copy"
import type { MovePlace } from "@obsidion/wallet-features/search/search"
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
  GradientSpinner,
  layer,
  layout,
  Menu,
  type MenuAction,
  PageStack,
  Pill,
  PinnedHead,
  RoundButton,
  size,
  space,
  TabBar,
  type TabBarItem,
  themedStyles,
  TopBar,
  useHeadInset,
  usePageSides,
} from "@obsidion/mobile-ds"
import type { Person } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { unreadCount } from "../../logic/notifications/notifications"
import { savingsMovable } from "../../logic/savings/savings"
import type { AppAction } from "../../logic/search/search"
import type { LogOutStops } from "../../logic/signOut/signOut"
import { BAR_TABS, type BarTab, type Page, type Tab } from "../../logic/stack/stack"
import type { PayTo } from "../PaySheet/PaySheet"
import { UniversalSearch } from "../UniversalSearch/UniversalSearch"
import { copy } from "./Shell.copy"

/**
 * A page with its own head, as someone's page, Activity, Request link, Add money, an investing
 * asset's page, an Invest deposit, Send, Request money, Contacts, Requests, Paylinks, Settings,
 * Account protection, Notifications and a split's pages have, so the top bar and the tab bar step
 * aside.
 * From iOS 26 the head of a page that scrolls is pinned over the page.
 */
const bare = (page: Page) =>
  page === "person" ||
  page === "activity" ||
  page === "notifications" ||
  page === "request" ||
  page === "addFunds" ||
  page === "deposit" ||
  page === "investAsset" ||
  page === "investDeposit" ||
  page === "send" ||
  page === "ask" ||
  page === "withdraw" ||
  page === "contacts" ||
  page === "requests" ||
  page === "openRequests" ||
  page === "openPaylinks" ||
  page === "settings" ||
  page === "protection" ||
  page === "split" ||
  page === "splitPage"

const NONE: readonly never[] = []

const TABS: Readonly<Record<BarTab, TabBarItem<BarTab>>> = {
  accounts: { name: "accounts", icon: "home", label: copy.nav.accounts },
  wallet: { name: "wallet", icon: "wallet", label: copy.nav.wallet },
  savings: { name: "savings", icon: "chart-line-up", label: copy.nav.savings },
  invest: { name: "invest", icon: "coins", label: copy.nav.invest },
}
const BAR_ITEMS = BAR_TABS.map((tab) => TABS[tab])

interface Props {
  engine: EngineClient
  /**
   * The search dock stands in for the tab bar: a grid button that lists the tabs, and the search at
   * full width at the screen's foot, out of the top bar.
   */
  dock: boolean
  /**
   * Absent on the way in, before the account opens: the menu's button shows the remembered
   * account's avatar, or the brand tile on a first run, and the search takes no typing.
   */
  account?: WalletAccount
  /** The open tab's pages, its own page first and the open page last. */
  pages: readonly [BarTab, ...Page[]]
  onTab(tab: Tab): void
  /** Opens someone the search found. */
  onOpen(person: Person): void
  /** Opens the chat with a saved wallet the search found. */
  onL1Wallet(address: string): void
  /** Opens Send with a tag in its search, for a pasted pay link. */
  onSend(tag: string): void
  /** Opens the claim sheet on a paylink pasted into the search, which the page holds as `id`. */
  onPaylink(id: string): void
  /** Opens the sheet of a split link pasted into the search, which the page holds as `id`. */
  onSplit(id: string): void
  /** Opens the pay sheet for a send typed into the search. */
  onPay(to: PayTo): void
  /** Opens Receive for a request typed into the search. */
  onRequest(amount: string): void
  /**
   * Opens the chat with a person the search offered and the request sheet over it, with the
   * account the search found.
   */
  onAsk(tag: string, amount?: string, address?: string): void
  /** Opens the deposit address of a token typed into the search. */
  onDeposit(token: DepositToken): void
  /** Opens the deposit address of an investing asset whose coin was typed into the search. */
  onInvestDeposit(line: EngineInvestLine): void
  /** Opens Add to Savings or Move to Wallet for a move typed into the search. */
  onMove(to: MovePlace, amount: string): void
  /** Opens an activity item the search found. */
  onDetail(item: ActivityItem): void
  /** Opens a page the search found. */
  onAction(action: AppAction): void
  /** Opens the scanner. */
  onScan(): void
  /** Opens the bell's page. */
  onNotifications(): void
  /** Whether Wallet hides the balance, which the search's Hide balance switch changes. */
  hidden: boolean
  onHide(hide: boolean): void
  /** Picks Dark or Light from the search's Dark mode switch. */
  onDark(dark: boolean): void
  /** A swipe from the left edge can take the open page back, on iOS. */
  swipeBack: boolean
  /** iOS took the open page away at the end of a swipe. */
  onSwipedBack(): void
  signingOut: boolean
  onSignOut(): void
  /** The payment a log out would stop, which Log out names and waits for. */
  logOutStops?: LogOutStops
  /** The last @tag used on the phone, whose avatar the menu's button shows on the way in. */
  remembered?: string
  /** Present while the demo runs: each page wears a Demo pill, and the menu offers to leave. */
  onLeaveDemo?(): void
  /**
   * A page: the open tab's pages, and each other tab's own page, which it keeps from the first time it opens. A page
   * stays while the pages opened over it are open.
   */
  children(page: Page): ReactNode
  /** Called once per page length as the open page nears its end, so a long list can show more. */
  onEnd?(): void
}

/**
 * The phone shell: the top bar, and the tab bar with the pages its tabs hold. The menu's button is
 * the account's avatar. With `dock`, the search dock at the screen's foot lists the tabs and holds
 * the search, and the tab bar stays hidden.
 */
export function Shell({
  engine,
  dock,
  account,
  pages,
  onTab,
  onOpen,
  onL1Wallet,
  onSend,
  onPaylink,
  onSplit,
  onPay,
  onRequest,
  onAsk,
  onDeposit,
  onInvestDeposit,
  onMove,
  onDetail,
  onAction,
  onScan,
  onNotifications,
  hidden,
  onHide,
  onDark,
  swipeBack,
  onSwipedBack,
  signingOut,
  onSignOut,
  logOutStops,
  remembered,
  onLeaveDemo,
  children,
  onEnd,
}: Props) {
  const styles = useStyles()
  const open = pages[0]
  const top = pages[pages.length - 1]!
  // A tab's page mounts when the tab first opens.
  const [opened, setOpened] = useState<ReadonlySet<BarTab>>(() => new Set([open]))
  if (!opened.has(open)) setOpened(new Set(opened).add(open))
  // The search dock's menu or search is open, which keeps the pages out of TalkBack's reach.
  const [covered, setCovered] = useState(false)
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
  const menuActions: MenuAction[] = [
    { icon: "gearshape", label: copy.settings, onPress: () => onTab("settings") },
    onLeaveDemo
      ? { icon: "rectangle.portrait.and.arrow.right", label: copy.leaveDemo, onPress: onLeaveDemo }
      : {
          icon: "rectangle.portrait.and.arrow.right",
          label: copy.logOut,
          destructive: true,
          onPress: confirmSignOut,
        },
  ]
  const search = {
    engine,
    contacts: account?.contacts?.all ?? NONE,
    l1Wallets: account?.contacts?.l1Wallets ?? NONE,
    recent: account?.contacts?.complete ? account.contacts.recent : undefined,
    activity: account?.activity?.items ?? NONE,
    ownTag: account?.tag,
    onOpen,
    onL1Wallet,
    onSend,
    onPaylink,
    onSplit,
    onPay,
    onRequest,
    onAsk,
    onDeposit,
    onInvestDeposit,
    onMove,
    onDetail,
    onAction,
    hidden,
    onHide,
    onDark,
    onNotifications,
    onLogOut: onLeaveDemo ? undefined : confirmSignOut,
    disabled: !account,
    savings: savingsMovable(account?.savings),
    invest: account?.invest?.available ? account.invest.lines : undefined,
  }
  const topBar = (scroll: Animated.Value, scrollView: RefObject<ScrollViewInstance | null>) => (
    <TopBar scroll={scroll} scrollView={scrollView}>
      {!account ? (
        face ? (
          <Avatar name={face} size={size.iconButton} />
        ) : (
          <BrandTile size={size.iconButton} />
        )
      ) : (
        <Menu label={copy.openMenu} actions={menuActions} glass>
          {face ? (
            <Avatar name={face} size={size.iconButton} glass />
          ) : (
            <RoundButton
              big
              tone="brand"
              icon="person"
              iconSize={size.menuIcon}
              label={copy.openMenu}
            />
          )}
        </Menu>
      )}
      {dock ? <View style={styles.spacer} /> : <UniversalSearch key={account?.tag} {...search} />}
      <RoundButton
        big
        icon="qr-code"
        iconSize={size.menuIcon}
        label={copy.scan}
        disabled={!account}
        glass
        onPress={() => {
          Keyboard.dismiss()
          onScan()
        }}
      />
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
        glass
        onPress={() => {
          Keyboard.dismiss()
          onNotifications()
        }}
      />
    </TopBar>
  )
  const tabBar = (
    <TabBar<BarTab>
      tabs={BAR_ITEMS}
      activeTab={open}
      onTabChange={onTab}
      hidden={dock || bare(top)}
    >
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
                    docked={dock && !bare(page)}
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
  )
  return (
    <View style={styles.screen}>
      {dock ? (
        <View
          collapsable={false}
          style={styles.page}
          importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        >
          {tabBar}
        </View>
      ) : (
        tabBar
      )}
      {dock && (
        <UniversalSearch
          key={account?.tag}
          {...search}
          dock={{
            menu: { tabs: BAR_ITEMS, activeTab: open, onTabChange: onTab },
            hidden: bare(top),
            onModalChange: setCovered,
          }}
        />
      )}
      {signingOut && account && (
        // Nothing else may start while the page wipes the account.
        <View
          style={styles.leaving}
          accessible
          accessibilityLabel={copy.loggingOut}
          accessibilityViewIsModal
        >
          <GradientSpinner />
        </View>
      )}
    </View>
  )
}

/**
 * A page in a tab's stack, scrolling under its top bar and the tab bar, whose safe area counts the shown tab bar, at the
 * bottom or in iPhone Duo's side rail. Its content stands at the page's sides, in a centered column on a wide window.
 * The top bar is the page's own, so it leaves with the page. A bare page has no top bar, and from iOS 26 it scrolls
 * under its own head instead, which `PinnedHead` pins over it. A fixed page fills the screen, so a chat's head and Send
 * stay put while its own list scrolls, and its head stays in its flow, as a bare page's does before iOS 26. It scrolls
 * itself only when its head and foot outgrow the screen, such as a rename form over a small phone's keyboard. It opens on
 * its head, and keeps its foot in view while the keyboard is up.
 */
function Page({
  bare,
  docked,
  fixed,
  demo,
  onEnd,
  topBar,
  children,
}: {
  bare: boolean
  /** The search dock stands over the page's foot, which the page scrolls clear of. */
  docked: boolean
  fixed: boolean
  /** The demo runs: the page opens with its pill. */
  demo: boolean
  onEnd?(): void
  topBar?(scroll: Animated.Value, scrollView: RefObject<ScrollViewInstance | null>): ReactNode
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const keyboard = useAndroidKeyboardOverlap()
  const scroll = useRef(new Animated.Value(0)).current
  const endedAt = useRef(0)
  const scrollView = useRef<ScrollViewInstance>(null)
  const toEnd = useFootInView(fixed, scrollView)
  const [headInset, onHeadInset] = useHeadInset()
  const body = [
    styles.pageBody,
    {
      paddingTop: insets.top + (bare ? (fixed ? space[16] : headInset) : layout.pageInset),
      paddingBottom: insets.bottom + space[24] + (docked ? size.dock + space[8] : 0),
      paddingLeft: sides.left,
      paddingRight: sides.right,
    },
  ]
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
          style={[styles.page, { marginBottom: keyboard }]}
        >
          <ScrollView
            ref={scrollView}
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
        <PinnedHead scrollView={scrollView} onInset={onHeadInset}>
          <Animated.ScrollView
            ref={scrollView}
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
        </PinnedHead>
      )}
      {topBar?.(scroll, scrollView)}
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

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  page: { flex: 1 },
  pageBody: { flexGrow: 1, gap: space[24] },
  spacer: { flex: 1 },
  demo: { alignItems: "center" },
  leaving: {
    ...StyleSheet.absoluteFill,
    zIndex: layer.overlay,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.overlay,
  },
}))
