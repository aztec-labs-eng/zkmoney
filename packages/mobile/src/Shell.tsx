import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ActivityIndicator,
  Alert,
  Animated,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import type { EngineClient } from "./engineClient"
import { failureWords } from "./failure"
import { copy as failureCopy } from "./failure.copy"
import { fill } from "./fill"
import { Icon, type IconName } from "./icons"
import { afterFindTag, type TagCheck } from "./pay"
import { copy } from "./Shell.copy"
import { color, opacity, radius, size, space, type } from "./theme"
import { Announced, Backdrop, Disc, Failure, GradientSpinner, pressable, RoundButton } from "./ui"

/** The pages the tab bar and the menu reach. */
export type Tab = "home" | "request" | "send"

const TABS: readonly { tab: Tab; icon: IconName }[] = [
  { tab: "home", icon: "home" },
  { tab: "request", icon: "payments-arrows" },
  { tab: "send", icon: "send" },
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
}

/** The web wallet's phone shell: the search and menu header, the page, and the tab bar. */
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
}: Props) {
  const insets = useSafeAreaInsets()
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const stuck = useRef(new Animated.Value(0)).current
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    Animated.timing(stuck, {
      toValue: scrolled ? 1 : 0,
      duration: 200,
      useNativeDriver: true,
    }).start()
  }, [stuck, scrolled])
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
  const tabBarHeight = 67 + insets.bottom
  return (
    <View style={styles.screen}>
      <Backdrop kind="shell" />
      <ScrollView
        style={styles.page}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEventThrottle={16}
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 8)}
        contentContainerStyle={[
          styles.pageBody,
          { paddingTop: insets.top + 96, paddingBottom: tabBarHeight + space[24] },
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
      <Animated.View
        pointerEvents="none"
        style={[styles.headerFill, { height: insets.top + 15 + 57 + 6, opacity: stuck }]}
      />
      <View style={[styles.header, { paddingTop: insets.top + 15 }]}>
        <TagSearch engine={engine} onOpen={setSearching} onPick={onPick} />
        <RoundButton big icon="menu" iconSize={30} label={copy.openMenu} onPress={openMenu} />
      </View>
      <View
        style={[styles.tabBar, { height: tabBarHeight, paddingBottom: insets.bottom }]}
        accessibilityRole="tablist"
        accessibilityLabel={copy.quickNav}
      >
        {TABS.map((item) => {
          const selected = item.tab === tab
          return (
            <Pressable
              key={item.tab}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => go(item.tab)}
              style={({ pressed }) => [
                styles.tabItem,
                !selected && styles.tabItemIdle,
                pressed && pressable.pressed,
              ]}
            >
              <Icon name={item.icon} size={24} color={color.textPrimary} />
              <Text style={styles.tabLabel} maxFontSizeMultiplier={1.3}>
                {copy.nav[item.tab]}
              </Text>
            </Pressable>
          )
        })}
      </View>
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

/** The header's @tag search, with what it found in a panel under it. */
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
    <View style={[styles.search, focused && styles.searchFocused]}>
      <Icon name="search-field" size={18} color={color.textPrimary} />
      <TextInput
        value={query}
        onChangeText={setQuery}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={copy.search.label}
        placeholder={copy.search.placeholder}
        placeholderTextColor={color.textSecondary}
        maxFontSizeMultiplier={1.3}
        selectionColor={color.fieldFocus}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="search"
        style={styles.searchInput}
      />
      <Text style={styles.searchDomain} maxFontSizeMultiplier={1.3}>
        {copy.search.domain}
      </Text>
      {open && (
        <View style={styles.results}>
          <SearchResult looked={looked} onPick={pick} />
        </View>
      )}
    </View>
  )
}

function SearchResult({ looked, onPick }: { looked: TagCheck; onPick(tag: string): void }) {
  switch (looked.status) {
    case "payable": {
      const { tag } = looked
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={fill(copy.found.open, { tag })}
          onPress={() => onPick(tag)}
          style={({ pressed }) => [styles.resultRow, pressed && pressable.pressed]}
        >
          <Disc letter={tag[0]} size={44} tone="avatar" />
          <View style={styles.resultText}>
            <Announced style={styles.resultTitle}>{`@${tag}`}</Announced>
            <Text style={styles.resultLead}>{copy.found.subtitle}</Text>
          </View>
          <Icon name="chevron-right" size={16} color={color.textSecondary} />
        </Pressable>
      )
    }
    case "failed":
      return (
        <View style={styles.resultRow}>
          <Announced style={styles.resultFailure}>
            {failureWords(looked.failure, failureCopy)}
          </Announced>
        </View>
      )
    case "unknown":
    case "invalid":
      return (
        <View style={styles.resultRow} accessible>
          <View style={styles.resultText}>
            <Announced style={styles.resultTitle}>{copy.notFound.title}</Announced>
            <Text style={styles.resultLead}>{copy.notFound.lead}</Text>
          </View>
        </View>
      )
    default:
      return (
        <View style={styles.resultRow} accessible accessibilityLabel={copy.lookingUp}>
          <GradientSpinner size={44} />
          <Text style={styles.resultTitle}>{copy.lookingUp}</Text>
        </View>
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
  const off = signingOut && styles.off
  return (
    <View
      style={[styles.menu, { paddingTop: insets.top + space[16] }]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
    >
      <View style={styles.menuHead}>
        <View style={styles.identity}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.receiveCode}
            accessibilityState={{ disabled: signingOut }}
            disabled={signingOut}
            hitSlop={space[4]}
            onPress={() => onTab("request")}
            style={({ pressed }) => [off, pressed && pressable.pressed]}
          >
            <Disc icon="qr-code" size={40} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={fill(copy.home, {
              identity: account.tag ? `${name}${copy.search.domain}` : `${name} ${copy.noName}`,
            })}
            accessibilityState={{ disabled: signingOut }}
            disabled={signingOut}
            onPress={() => onTab("home")}
            style={({ pressed }) => [styles.identityText, off, pressed && pressable.pressed]}
          >
            <Text style={styles.identityName} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {name}
            </Text>
            <Text style={styles.identityDomain} maxFontSizeMultiplier={1.3}>
              {account.tag ? copy.search.domain : copy.noName}
            </Text>
          </Pressable>
        </View>
        <RoundButton
          big
          icon="x"
          iconSize={32}
          label={copy.closeMenu}
          disabled={signingOut}
          onPress={onClose}
        />
      </View>
      <View style={styles.menuRule} />
      {TABS.map((item) => (
        <MenuItem
          key={item.tab}
          icon={item.icon}
          label={copy.nav[item.tab]}
          active={item.tab === tab}
          disabled={signingOut}
          onPress={() => onTab(item.tab)}
        />
      ))}
      <View style={styles.menuRule} />
      <MenuItem icon="logout" label={copy.logOut} busy={signingOut} onPress={onSignOut} />
      {failure && <Failure failure={failure} style={styles.menuFailure} />}
    </View>
  )
}

function MenuItem({
  icon,
  label,
  active,
  busy,
  disabled,
  onPress,
}: {
  icon: IconName
  label: string
  active?: boolean
  busy?: boolean
  disabled?: boolean
  onPress(): void
}) {
  const tint = active ? color.textPrimary : color.textSecondary
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, busy, disabled }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuItem,
        active && styles.menuItemActive,
        disabled && styles.off,
        pressed && pressable.pressed,
      ]}
    >
      <View style={styles.menuIcon}>
        {busy ? <ActivityIndicator color={tint} /> : <Icon name={icon} size={24} color={tint} />}
      </View>
      <Text style={[styles.menuLabel, { color: tint }]}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  page: { flex: 1 },
  pageBody: { flexGrow: 1, paddingHorizontal: space[24], gap: space[24] },
  headerFill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    // The web's 24px blur behind it is out of reach, so the fill is denser.
    backgroundColor: "rgba(29, 10, 58, 0.9)",
  },
  header: {
    position: "absolute",
    top: 0,
    left: space[24],
    right: space[24],
    flexDirection: "row",
    alignItems: "center",
    gap: space[20],
    zIndex: 2,
  },
  search: {
    flex: 1,
    height: 57,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[24],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.glassRim,
    backgroundColor: color.glass,
  },
  searchFocused: {
    borderColor: "rgba(255, 255, 255, 0.3)",
    boxShadow: "0 0 8px 2px rgba(255, 255, 255, 0.15)",
  },
  searchInput: {
    flex: 1,
    alignSelf: "stretch",
    fontFamily: type.label.fontFamily,
    fontSize: type.label.fontSize,
    color: color.textPrimary,
  },
  searchDomain: { ...type.bodyMed, color: color.textSecondary },
  results: {
    position: "absolute",
    top: 57 + space[8],
    left: 0,
    right: -(size.iconButton + space[20]),
    padding: space[12],
    gap: space[8],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.06)",
    backgroundColor: color.sheet,
  },
  resultRow: { flexDirection: "row", alignItems: "center", gap: space[16], minHeight: 52 },
  resultText: { flex: 1, gap: 2 },
  resultTitle: { ...type.label, color: color.textPrimary },
  resultLead: { ...type.caption, color: color.textSecondary },
  resultFailure: { ...type.body, color: color.bad, flex: 1 },
  tabBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    paddingTop: 6,
    paddingHorizontal: space[12],
    borderTopLeftRadius: radius[16],
    borderTopRightRadius: radius[16],
    backgroundColor: color.sheet,
    boxShadow: "0 -4px 7.5px 6px rgba(0, 0, 0, 0.5)",
  },
  tabItem: { flex: 1, height: 55, alignItems: "center", justifyContent: "center", gap: 2 },
  tabItemIdle: { opacity: 0.8 },
  tabLabel: { ...type.body, color: color.textPrimary },
  menu: {
    ...StyleSheet.absoluteFill,
    zIndex: 3,
    paddingHorizontal: space[40],
    gap: space[16],
    backgroundColor: color.menu,
  },
  menuHead: { flexDirection: "row", alignItems: "center", gap: space[12] },
  identity: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    height: 50,
    paddingLeft: 5,
    paddingRight: space[12],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.glassRim,
    backgroundColor: color.glass,
  },
  identityText: { flex: 1 },
  identityName: {
    ...type.label,
    fontFamily: type.nav.fontFamily,
    letterSpacing: -0.4,
    color: color.textPrimary,
  },
  identityDomain: { ...type.fine, letterSpacing: 1, color: color.textSecondary },
  menuRule: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    minHeight: 52,
    paddingHorizontal: space[16],
    borderRadius: radius[12],
  },
  menuItemActive: { backgroundColor: color.group },
  menuIcon: { width: 24, alignItems: "center" },
  menuLabel: type.nav,
  menuFailure: { paddingHorizontal: space[16] },
  off: { opacity: opacity.off },
})
