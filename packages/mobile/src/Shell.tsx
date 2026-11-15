import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Alert, Keyboard, Pressable, ScrollView, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  Backdrop,
  color,
  Disc,
  Divider,
  GradientSpinner,
  IdentityChip,
  layer,
  layout,
  ListRow,
  MenuItem,
  RoundButton,
  SearchField,
  size,
  space,
  TabBar,
  TopBar,
  useTabBarHeight,
  type TabBarItem,
} from "./ds"
import type { EngineClient } from "./engineClient"
import { failureWords } from "./failure"
import { copy as failureCopy } from "./failure.copy"
import { FailureMessage } from "./FailureMessage"
import { fill } from "./fill"
import { afterFindTag, type TagCheck } from "./pay"
import { copy } from "./Shell.copy"

/** The pages the menu reaches. */
export type Tab = "home" | "request" | "send" | "activity"

/** The tab bar: every page but Activity, which Home's card and the menu open. */
const TABS: readonly TabBarItem<Tab>[] = [
  { key: "home", icon: "home", label: copy.nav.home },
  { key: "request", icon: "payments-arrows", label: copy.nav.request },
  { key: "send", icon: "send", label: copy.nav.send },
]

const MENU: readonly TabBarItem<Tab>[] = [
  ...TABS,
  { key: "activity", icon: "history-clock", label: copy.nav.activity },
]

/** A tag is looked up once the user stops typing. */
const LOOKUP_AFTER_MS = 400
const CHECKING: TagCheck = { status: "checking" }

interface Props {
  engine: EngineClient
  account: EngineAccount
  tab: Tab
  onTab(tab: Tab): void
  /** A payable tag the search found and the user picked. */
  onPick(tag: string): void
  signingOut: boolean
  /** Why the page could not be asked to sign out. */
  signOutFailure?: EngineFailure
  onSignOut(): void
  children: ReactNode
  /** A sheet over the page. */
  sheet?: ReactNode
  /** Called once per page length as the page nears its end, so a long list can show more. */
  onEnd?(): void
}

/** The web wallet's phone shell: the top bar, the page, and the tab bar. */
export function Shell({
  engine,
  account,
  tab,
  onTab,
  onPick,
  signingOut,
  signOutFailure,
  onSignOut,
  children,
  sheet,
  onEnd,
}: Props) {
  const insets = useSafeAreaInsets()
  const endedAt = useRef(0)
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
        style={styles.page}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEventThrottle={16}
        onContentSizeChange={(_, height) => {
          // A shorter page, such as another tab or filter, starts the paging over.
          if (height < endedAt.current) endedAt.current = 0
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
          {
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
      <TopBar scrolled={scrolled}>
        <TagSearch engine={engine} onOpen={setSearching} onPick={onPick} />
        <RoundButton
          big
          icon="menu"
          iconSize={size.menuIcon}
          label={copy.openMenu}
          onPress={openMenu}
        />
      </TopBar>
      <TabBar items={TABS} selected={tab} onSelect={go} label={copy.quickNav} />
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

/** The top bar's @tag search, with what it found in a panel under it. */
function TagSearch({
  engine,
  onOpen,
  onPick,
}: {
  engine: EngineClient
  onOpen(open: boolean): void
  onPick(tag: string): void
}) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const [looked, setLooked] = useState(CHECKING)
  const typed = query.trim()
  const open = focused && !!typed

  useEffect(() => onOpen(focused), [focused, onOpen])

  useEffect(() => {
    if (!typed) return
    setLooked(CHECKING)
    let current = true
    const timer = setTimeout(() => {
      void engine.request("findTag", { tag: typed }).then((reply) => {
        if (current) setLooked(afterFindTag(reply, typed))
      })
    }, LOOKUP_AFTER_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, typed])

  const pick = (tag: string) => {
    setQuery("")
    Keyboard.dismiss()
    onPick(tag)
  }

  return (
    <SearchField
      value={query}
      onChangeText={setQuery}
      focused={focused}
      onFocusChange={setFocused}
      label={copy.search.label}
      placeholder={copy.search.placeholder}
      suffix={copy.search.domain}
      results={open && <SearchResult looked={looked} onPick={pick} />}
    />
  )
}

function SearchResult({ looked, onPick }: { looked: TagCheck; onPick(tag: string): void }) {
  switch (looked.status) {
    case "payable": {
      const { tag } = looked
      return (
        <ListRow
          size="large"
          leading={<Disc letter={tag[0]} size={size.avatar} tone="avatar" />}
          title={`@${tag}`}
          subtitle={copy.found.subtitle}
          announce
          accessibilityLabel={fill(copy.found.open, { tag })}
          onPress={() => onPick(tag)}
        />
      )
    }
    case "failed":
      return (
        <ListRow size="large">
          <Announced tone="bad" style={styles.resultFailure}>
            {failureWords(looked.failure, failureCopy)}
          </Announced>
        </ListRow>
      )
    case "unknown":
    case "invalid":
      return (
        <ListRow size="large" title={copy.notFound.title} subtitle={copy.notFound.lead} announce />
      )
    default:
      return (
        <ListRow
          size="large"
          leading={<GradientSpinner size={size.avatar} />}
          title={copy.lookingUp}
          accessibilityLabel={copy.lookingUp}
        />
      )
  }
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
          domain={account.tag ? copy.search.domain : copy.noName}
          codeLabel={copy.receiveCode}
          nameLabel={fill(copy.home, {
            identity: account.tag ? `${name}${copy.search.domain}` : `${name} ${copy.noName}`,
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
          key={item.key}
          icon={item.icon}
          label={item.label}
          active={item.key === tab}
          disabled={signingOut}
          onPress={() => onTab(item.key)}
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
  resultFailure: { flex: 1 },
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
