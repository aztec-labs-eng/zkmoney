import type { TokenName } from "./tokens"

/**
 * Every component of the two design systems, by one name: its export from `@obsidion/web-ds` (`web`) and from the
 * app's `@obsidion/mobile-ds` (`native`). A component one platform lacks names only the other. Each front that draws this
 * package fails its tests on a component it exports that this list does not name, so a new component is a decision
 * here first.
 */
export interface ComponentEntry {
  readonly web?: string
  readonly native?: string
  /** Where the web wallet draws it today when the web design system does not. */
  readonly note?: string
}

export const components = {
  ActiveFilters: { web: "ActiveFilters", native: "ActiveFilters" },
  ActivityRow: { web: "ActivityListRow", native: "ActivityRow" },
  ActivityRowSkeleton: {
    native: "ActivityRowSkeleton",
    note: "the web wallet's ActivityListSkeleton",
  },
  AlertBadge: { web: "AlertBadge" },
  AmountField: { native: "AmountField", note: "the redesign's amount on its own tile" },
  AmountChipRow: { web: "AmountChipRow" },
  AmountSourceCard: { web: "AmountSourceCard" },
  Announced: { native: "Announced" },
  ArcSpinner: { web: "ArcSpinner" },
  AuroraBackground: { web: "AuroraBackground" },
  Avatar: { web: "GradientInitialAvatar", native: "Avatar" },
  AztecMark: { web: "AztecMark", native: "AztecMark" },
  Backdrop: { native: "Backdrop", note: "the grain of the app's Film and Fine backgrounds" },
  BalanceSkeleton: { native: "BalanceSkeleton" },
  BrandLockup: { native: "BrandLockup" },
  BrandTile: { native: "BrandTile" },
  Button: { web: "PrimaryGradientButton", native: "Button" },
  Callout: { native: "Callout" },
  Card: { web: "Card", native: "Card" },
  ChainIcon: { native: "ChainIcon", note: "the web wallet's ui/parts ChainIcon" },
  ChatBubble: { native: "ChatBubble", note: "the web wallet's ChatBubble" },
  ChatHeader: { native: "ChatHeader" },
  CheckRow: { native: "CheckRow", note: "the web wallet's SavingsTermsAccept checkbox" },
  ChecklistRow: { web: "ChecklistRow" },
  Chip: { native: "Chip", note: "the web wallet's .ww-activity__chip" },
  ChipRow: { native: "ChipRow", note: "the web wallet's .ww-chip-row" },
  ChoiceCard: { web: "ChoiceCard", native: "ChoiceCard" },
  CoinIcon: { native: "CoinIcon", note: "the web wallet's ui/parts CoinIcon" },
  ComingSoonPill: { web: "ComingSoonPill" },
  ConfirmationSheetHeader: { web: "ConfirmationSheetHeader" },
  ConfirmationSheetPartyCard: { web: "ConfirmationSheetPartyCard" },
  ConfirmationSheetSectionLabel: { web: "ConfirmationSheetSectionLabel" },
  ConfirmationSheetShell: { web: "ConfirmationSheetShell" },
  ContactRow: { web: "ContactRow" },
  CopyableLinkRow: { web: "CopyableLinkRow" },
  CountBadge: { web: "CountBadge", native: "CountBadge" },
  CrossFade: { native: "CrossFade" },
  DateRangeFields: { web: "DateRangeFields", native: "DateRangeFields" },
  DestructiveActionButton: { web: "DestructiveActionButton" },
  DetailRow: { web: "ConfirmationSheetDetailRow", native: "DetailRow" },
  DetailRows: { native: "DetailRows", note: "the web wallet's .ww-txd__card" },
  Disc: { web: "IconCircle", native: "Disc" },
  Divider: { native: "Divider" },
  DoubleCheckIcon: { web: "DoubleCheckIcon" },
  EmptyState: { native: "EmptyState" },
  EntryCard: { native: "EntryCard", note: "the web's EntryTiles, each a MenuListRow" },
  FactBox: { web: "FactBox" },
  Field: { web: "TextField", native: "Field" },
  FilterSection: { web: "FilterSection", native: "FilterSection" },
  Glass: { native: "Glass" },
  GlassRowCard: { web: "GlassRowCard" },
  GlyphShimmer: {
    native: "GlyphShimmer",
    note: "the web wallet's shimmer clipped to the glyphs, .ww-home__balance-value--syncing",
  },
  GradientHeroCard: { web: "GradientHeroCard" },
  GradientSpinner: { web: "GradientSpinner", native: "GradientSpinner" },
  GradientText: { web: "GradientText" },
  GradientToggle: { web: "GradientToggle" },
  GroupLabel: { native: "GroupLabel" },
  HashLink: { native: "HashLink" },
  HintRow: { native: "HintRow" },
  HoldingRow: { web: "HoldingRow" },
  HoldingSelect: { web: "HoldingSelect" },
  HomeQuickActionsRow: { web: "HomeQuickActionsRow" },
  Icon: { web: "Icon", native: "Icon" },
  IconTile: { native: "IconTile" },
  IdentityChip: { native: "IdentityChip" },
  InfoBox: { web: "InfoBox" },
  KeyStatusRow: { web: "KeyStatusRow" },
  LinkRow: { native: "LinkRow", note: "the web wallet's CreateWalletStep .legal links" },
  LiquidGlassPill: { web: "LiquidGlassPill" },
  ListRow: { web: "ListRow", native: "ListRow" },
  MarkStack: { web: "MarkStack", native: "MarkStack" },
  Menu: {
    native: "Menu",
    note: "the system's own menu: a UIMenu on iOS, Material's dropdown menu on Android",
  },
  ModalBackground: { web: "ModalBackground" },
  MonthCalendar: { web: "MonthCalendar", native: "MonthCalendar" },
  MoreButton: { native: "MoreButton", note: "the web wallet's .homeTxnsViewall" },
  NetworkPicker: {
    native: "NetworkPicker",
    note: "the network of Add money and Send to a wallet address",
  },
  NextSteps: { web: "NextSteps" },
  Notice: { native: "Notice" },
  NoticeRow: { native: "NoticeRow" },
  NotificationRow: { native: "NotificationRow", note: "the web wallet's NotificationsPanel row" },
  NoteLine: {
    native: "NoteLine",
    note: "the redesign's line under Wallet's buttons that says why Send is off",
  },
  NudgeCard: { web: "NudgeCard" },
  NumberedStepRow: { web: "NumberedStepRow", native: "NumberedStepRow" },
  OnchainPrivacyBanner: { web: "OnchainPrivacyBanner" },
  PageDots: { native: "PageDots", note: "Paper's pager dots under a balance" },
  PageStack: { native: "PageStack" },
  PageStrip: { native: "PageStrip", note: "Paper's balances that the page dots slide between" },
  PaymentMethodGrid: { web: "PaymentMethodGrid" },
  PickRow: { web: "PickRow", native: "PickRow" },
  Pill: { native: "Pill" },
  PinnedHead: { native: "PinnedHead" },
  PriceChart: { native: "PriceChart", note: "the web wallet's Invest PriceChart" },
  ProfileBackground: { web: "ProfileBackground" },
  ProgressSpinner: { web: "ProgressSpinner" },
  ProtectionCard: { web: "ProtectionCard", native: "ProtectionCard" },
  PromoBanner: { web: "PromoBanner" },
  PurpleBlueGradientBackground: { web: "PurpleBlueGradientBackground" },
  Qr: { native: "Qr", note: "the web wallet's StyledQr" },
  QrCard: { native: "QrCard" },
  RadialPurpleBackground: { web: "RadialPurpleBackground" },
  RatePill: { web: "RatePill" },
  RingSpinner: { native: "RingSpinner" },
  RoundButton: { web: "GlassCircleButton", native: "RoundButton" },
  RowChevron: { web: "RowChevron" },
  RowGroup: { web: "RowGroup", native: "RowGroup" },
  ScreenHeader: { native: "ScreenHeader" },
  ScreenNavBar: { web: "ScreenNavBar" },
  SearchBar: { native: "SearchBar" },
  SearchDock: { native: "SearchDock" },
  SearchField: { native: "SearchField" },
  SearchOverlay: { native: "SearchOverlay" },
  SearchResultRow: { web: "SearchResultRow" },
  SegmentedControl: { web: "SegmentedControl", native: "SegmentedControl" },
  SettingsGroup: {
    native: "SettingsGroup",
    note: "the web wallet's settings sections, each of web-ds SettingsRow rows",
  },
  SettingsRow: { web: "SettingsRow" },
  Sheet: { native: "Sheet", note: "the web wallet's Modal" },
  SheetCard: { web: "SheetCard" },
  SheetDragHandle: { web: "SheetDragHandle" },
  SheetHead: { native: "SheetHead" },
  SheetShell: { web: "SheetShell" },
  SheetSurface: { web: "SheetSurface" },
  Shimmer: { web: "Shimmer", native: "Shimmer" },
  ShortcutTile: { native: "ShortcutTile" },
  SkeletonBlock: { web: "SkeletonBlock", native: "SkeletonBlock" },
  Spinner: { web: "Spinner" },
  StatusBadge: { web: "StatusBadge", native: "StatusBadge" },
  StatusPill: { web: "StatusPill", native: "StatusPill" },
  StepTracker: { web: "StepTracker" },
  StoryRingAvatar: { web: "StoryRingAvatar" },
  TabBar: { web: "TabBar", native: "TabBar" },
  TabBarShell: { web: "TabBarShell" },
  Text: { native: "Text" },
  TextButton: { native: "TextButton" },
  TextTabs: { native: "TextTabs", note: "the web wallet's .homeTxnsTabs" },
  TitleGradientText: { web: "TitleGradientText" },
  TitledGlassRowCard: { web: "TitledGlassRowCard" },
  Toast: { web: "Toast", native: "Toast" },
  TopBar: { native: "TopBar" },
  TopNavBar: { web: "TopNavBar" },
  TopNavBarStackedTitle: { web: "TopNavBarStackedTitle" },
  TopNavIconButton: { web: "TopNavIconButton" },
  TransactionKindChip: { web: "TransactionKindChip" },
  TransferAmountCard: { web: "TransferAmountCard" },
  TwoPartyAmountCard: { web: "TwoPartyAmountCard" },
  Viewfinder: {
    native: "Viewfinder",
    note: "the web wallet's .ww-scan__preview and .ww-scan__frame",
  },
  ZkMoneyRoot: { web: "ZkMoneyRoot" },
} as const satisfies Record<string, ComponentEntry>

export type ComponentName = keyof typeof components

/**
 * A transaction's status, as a badge shows it: the token that colors its label, its fill at 3% of that color, and
 * whether a clock follows the label because the status can still change.
 */
export const statusTones = {
  pending: { color: "accent-orange", clock: true },
  awaitingClaim: { color: "accent-gold", clock: true },
  request: { color: "accent-gold", clock: true },
  failed: { color: "accent-pink", clock: false },
  cancelled: { color: "text-secondary", clock: false },
  paid: { color: "accent-green", clock: false },
} as const satisfies Record<string, { color: TokenName; clock: boolean }>

export type StatusTone = keyof typeof statusTones

/**
 * The props every platform's version of a component takes, by the same names. A platform's version may take
 * more. Each front that draws this package fails its typecheck when its version stops taking one of these. Event,
 * accessibility and styling props in a platform's own idiom, icon names and element slots stay out.
 */
export interface ComponentContracts {
  ActivityRow: { counterparty: string; timestamp: string; amount: string }
  Avatar: { name: string; size?: number }
  Button: { title: string; buttonStyle?: "gradient" | "secondary"; isDisabled?: boolean }
  Card: { padding?: number }
  DetailRow: { label: string; value: string }
  Disc: { size?: number }
  Field: { value: string; label: string; placeholder?: string; autoFocus?: boolean; error?: string }
  GradientSpinner: { size?: number }
  /** Each platform names its own glyphs: the app draws the phone set's under the names it shares. */
  Icon: { size: number; color: string }
  ListRow: { title: string; subtitle: string }
  NumberedStepRow: { index: number }
  RoundButton: { size?: number; disabled?: boolean }
  StatusBadge: { label: string }
  TabBar: { activeTab: string; onTabChange(name: string): void }
}
