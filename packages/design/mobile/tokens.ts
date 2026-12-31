import { statusTones, type StatusTone } from "../core/src/components"
import { staticFonts } from "../core/src/fonts"
import {
  px,
  textStyles,
  themeValues,
  type TextStyle,
  type TextStyleName,
  type Theme,
} from "../core/src/tokens"

/**
 * The mobile design system's tokens. The colors, gradients, shadows, spacing, radii, fonts and type
 * are `@obsidion/design-core`'s, under the names the app's screens use. The sizes and the layout are
 * the app's own.
 */

/** The dark theme's values. Spacing, radii, fonts and type are the same in both themes. */
const dark = themeValues("dark")

/**
 * The colors, gradients, tones, badges, stops and shadows of one theme. The page is Film: a grain
 * that `Backdrop` draws over its color, with tiles and controls tuned to it.
 */
function palette(theme: Theme) {
  const design = themeValues(theme)
  const page = design["surface-page-film"]
  const tile = design["surface-tile-film"]
  const control = design["surface-control-film"]
  return {
    color: {
      /** The page's color: its grain's average, which `Backdrop` draws over. */
      canvas: page,
      /** A sheet's fill: flat, at the page's color. */
      sheet: page,
      /** A sheet's rim along its top. */
      sheetRim: control,
      /** The menu's fill, and its rim. */
      menu: tile,
      menuRim: control,
      /** A card's, a row's, a field's and a round button's fill, and the tab bar's on Android and iOS 18. */
      tile,
      /** What the search dock floats over the page: its buttons, its field and its menu's tabs. */
      float: design["surface-dock"],
      /**
       * The search dock's search icon while its search is open: the action color, and in dark the
       * strong text, since the action's blue is barely lighter than the dark field.
       */
      dockSearching: theme === "dark" ? design["text-strong"] : design["border-active"],
      /** A secondary button's, a chip's and an initial disc's fill, and a menu item that is on. */
      control,
      /** A danger button's fill: the bad tone, faint. */
      danger: design["surface-pink"],
      /** A focused field's rim. */
      fieldFocus: design["border-active"],
      /** The flat color under the action gradient, for what cannot draw a gradient, such as the tab bar. */
      action: design["border-active"],
      /** A link's words, lighter in dark so they read on the dark tiles. */
      link: design["text-link"],
      /** A small label capsule's fill, such as the currency beside an amount. */
      chip: control,
      /** The rim of a SegmentedControl's lens. */
      lensRim: design["border-hint"],
      /** The dashed rim of a hint row. */
      hintRim: design["border-hint"],
      /** The dashed edge of a coming mark in a MarkStack. */
      comingRim: design["brand-disabled-text"],
      /** The disc behind Aztec's symbol, dark in both themes. */
      aztecMark: design["surface-aztec-mark"],
      /** The hairline rim of a done row, such as a share already paid. */
      doneRim: design["border-hairline"],
      /** A toast's fill: the strong text's color, so it stands out from the page in both themes. */
      toast: design["text-strong"],
      /** A toast's words and check, in the page's color. */
      toastText: page,
      divider: control,
      overlay: design["surface-scrim"],
      /** Tints Liquid Glass under a muted line, at an alpha that suits the iOS version. */
      glassShade: design["surface-glass-shade"],
      /** The top bar's fill once a page scrolls under it, which the page's grain, if any, covers. */
      topBarFill: page,
      /** The tile behind the brand lockup's art, dark in both themes as the light artboards draw it. */
      brandTile: dark["surface-canvas"],
      /** The text on the brand tile, light in both themes. */
      brandText: dark["text-strong"],
      textPrimary: design["text-strong"],
      textSecondary: design["text-subtle"],
      /** The lead under a title on a page with no shell. */
      textLead: design["text-secondary"],
      textMuted: design["text-subtle"],
      bad: design["accent-pink"],
      warn: design["accent-yellow"],
      /** A credit's amount. */
      good: design["accent-good"],
      /** A pending badge. */
      pending: design["accent-orange"],
      /** An awaiting-claim or request badge. */
      awaiting: design["accent-gold"],
      qrDark: design["surface-qr"],
      /** A QR code's light modules, and glyphs and text on the action gradient, in both themes. */
      white: design["surface-white"],
      /** The light a Shimmer sweeps across its blocks. */
      shimmer: design["skeleton-light"],
    },
    gradient: {
      /** The main action and an option's mark. */
      brand: design["gradient-action"],
      /** The page fading into its color under the search dock. */
      dockFade: design["gradient-dock-fade"],
    },
    /** The badge on a disc's corner, by where what it marks stands: its fill and its glyph. */
    tone: {
      pending: { fill: design["tone-pending-fill"], glyph: design["tone-pending-glyph"] },
      failed: { fill: design["tone-failed-fill"], glyph: design["tone-failed-glyph"] },
      waiting: { fill: design["tone-warn-fill"], glyph: design["tone-warn-glyph"] },
    },
    /** A callout's tints, each a fill and the color of its glyph and title, and the button on the red and amber tiles. */
    callout: {
      bad: { fill: design["tone-failed-fill"], ink: design["tone-failed-glyph"] },
      warn: { fill: design["tone-warn-fill"], ink: design["tone-warn-glyph"] },
      button: design["tone-tint-control"],
    },
    /** A status badge's text color, by tone. */
    badge: Object.fromEntries(
      Object.entries(statusTones).map(([name, { color: token }]) => [name, design[token]]),
    ) as Readonly<Record<StatusTone, string>>,
    /** Gradients drawn in SVG, as their stops from start to end. */
    stops: { spinner: [design["spinner-start"], design["spinner-end"]] },
    shadow: {
      /** The lift of what floats over the page, such as the menu. */
      float: design["shadow-float"],
      /** The lift of the search dock's buttons, field and tabs, and of a SegmentedControl's lens. */
      dock: design["shadow-dock"],
    },
  } as const
}

export type Palette = ReturnType<typeof palette>

/**
 * Each theme's palette. A component takes the one on screen, through `usePalette` or
 * `themedStyles`.
 */
export const palettes: Readonly<Record<Theme, Palette>> = {
  dark: palette("dark"),
  light: palette("light"),
}

export const space = {
  2: px(dark["space-2"]),
  4: px(dark["space-4"]),
  6: px(dark["space-6"]),
  8: px(dark["space-8"]),
  10: px(dark["space-10"]),
  12: px(dark["space-12"]),
  16: px(dark["space-16"]),
  20: px(dark["space-20"]),
  24: px(dark["space-24"]),
  32: px(dark["space-32"]),
  40: px(dark["space-40"]),
} as const

export const radius = {
  8: px(dark["radius-8"]),
  12: px(dark["radius-12"]),
  16: px(dark["radius-16"]),
  22: px(dark["radius-22"]),
  24: px(dark["radius-24"]),
  32: px(dark["radius-32"]),
  full: px(dark["radius-full"]),
} as const

export const opacity = {
  pressed: 0.7,
  off: 0.4,
  idle: 0.8,
  /** A done row's disc and words, such as a paid share's on a PickRow: the web's. */
  done: 0.5,
  /** A figure under a GlyphShimmer, where its light is not: the web's `--glyph-shimmer-base`. */
  shimmerBase: 0.55,
  /** The top of the fade under a price chart's line, as the web's chart draws it. */
  chartFade: 0.22,
  /**
   * The page's color over the page while the search dock's menu or search is open, where the page
   * does not blur. Nearly opaque, since the search's results sit on it.
   */
  dockScrim: 0.95,
  /** The same, lighter over the page's blur on iOS 26. */
  dockBlurScrim: 0.55,
  /** A disc of white on the action fill, such as the open tab's in the search dock's menu. */
  onBrandDisc: 0.2,
} as const

export const size = {
  /** A button's height. */
  cta: 48,
  /** A price chart's height, its line's width and its marked price's dot's radius. */
  chart: 180,
  chartLine: 2,
  chartDot: 4,
  field: 48,
  /** The top bar's square buttons and its search. */
  iconButton: 40,
  /** A page's back button. */
  glassCircle: 44,
  /** A sheet's back and close buttons. */
  sheetButton: 36,
  /** A list row's least height. */
  row: 52,
  /** An empty list's least height. */
  emptyList: 72,
  /** The widest a centered lead line runs. */
  readable: 306,
  /** The launch screen's brand tile, which the welcome screen's carries on from. */
  launchTile: 120,
  /** The room the welcome screen's buttons stand in: two, or one at its foot. */
  welcomeActions: 108,
  /** The welcome screen's foot, from under its buttons to the screen's bottom edge. */
  welcomeFoot: 80,
  /** A button that fits its label, such as a sheet's "Got it". */
  compactButton: 168,
  qr: 160,
  /** A paylink's code on the sheet that shares it. */
  paylinkQr: 160,
  /** A person's disc in a list row, and the spinner that holds its place. */
  avatar: 40,
  /** The disc leading an activity row, and the badge on its corner. */
  rowMark: 40,
  rowBadge: 22,
  /** The mark leading an option, such as Send's Paylink. */
  optionMark: 40,
  /** The initial's disc, or the mark, leading a `PickRow`. */
  pickMark: 32,
  /** The check on a finished payment's sheet. */
  resultMark: 64,
  /** The disc over a failed payment's outcome sheet, and the badge on its corner. */
  outcomeMark: 56,
  outcomeBadge: 24,
  /** The spinner, or the passkey's disc, on a payment's sheet while it waits. */
  waitMark: 44,
  /** The disc or spinner leading a compact notice, such as a payment's on Wallet. */
  noticeMark: 32,
  /** The disc or spinner leading a notification. */
  notificationMark: 36,
  /** The mark leading a Settings row that opens a page, such as Account protection. */
  settingsMark: 32,
  /** The light along a running notice's foot. */
  noticeSweep: 3,
  /** The height of a protection card's bar. */
  protectionBar: 6,
  /** The icon leading a note line. */
  noteIcon: 16,
  /** The spinner on the signing-in card. */
  cardSpinner: 40,
  /** The icon in the menu button. */
  menuIcon: 24,
  /** The least width, and the height, of a pill that holds a count. */
  countBadge: 20,
  /** The height of a day in a `MonthCalendar`. */
  calendarDay: 40,
  /** An activity row's action button. */
  rowAction: 40,
  /** The icon leading an activity row's action. */
  rowActionIcon: 16,
  /** The glyph on an activity row's disc. */
  rowGlyph: 20,
  /** A callout's glyph, its buttons, and the chevron of one that opens. */
  calloutGlyph: 20,
  calloutButton: 36,
  calloutChevron: 16,
  /** The alert glyph before a field's error. */
  fieldErrorIcon: 16,
  /** The clock on a status badge. */
  badgeIcon: 12,
  /** The icon before a status badge's word, such as Private payment's shield. */
  badgeLeadIcon: 14,
  /** The eye beside the wallet's balance, which hides it. */
  balanceEye: 16,
  /** The disc on the card of the person Send found. */
  foundAvatar: 48,
  /** An icon tile's disc, its icon, and the width its label may take under it. */
  iconTileDisc: 56,
  iconTileIcon: 24,
  iconTile: 72,
  /** A shortcut tile's disc and its icon. */
  shortcutDisc: 40,
  shortcutIcon: 20,
  /** The cross at a search field's end, which empties it. */
  clearIcon: 14,
  /** The explorer icon after a transaction hash. */
  hashIcon: 14,
  /** The counterparty's avatar over a transaction detail sheet's title. */
  sheetAvatar: 52,
  /** The account's avatar at the head of Settings. */
  profileAvatar: 64,
  /** The plain icon in the avatar's place on a detail sheet, such as a deposit's. */
  sheetGlyph: 28,
  /** A chat's avatars, beside a bubble. */
  chatAvatar: 40,
  /** A chat bubble's narrowest and widest. */
  bubbleMin: 150,
  bubbleMax: 240,
  /** The disc over an empty state's title. */
  emptyMark: 56,
  /** The line under an empty state's title. */
  emptyCopy: 222,
  /** A MarkStack's round slots, how far each covers the next, and the mark inside one. */
  stackSlot: 64,
  stackOverlap: 14,
  stackMark: 58,
  /** A coming mark's dashed edge, around the mark, and its glyph. */
  stackRim: 1.5,
  stackGlyph: 24,
  /** A row's button, such as Add contact. */
  rowButton: 32,
  /** A dot that marks something new, or the inner dot of a selected radio circle. */
  dot: 6,
  /** A radio circle's outer diameter, such as a ChoiceCard's. */
  radio: 18,
  /** The rim of a ChoiceCard and of its radio. */
  choiceRim: 1.5,
  /** A segment of a SegmentedControl, inside its track. */
  segment: 44,
  /** The search dock's grid button and field. */
  dock: 56,
  /** A tab in the search dock's menu. */
  dockTab: 52,
  /** The room its menu's tabs have for their names, wider than any. */
  dockMenu: 240,
  /** The arms of the corners a scanned code lines up in. */
  viewfinderCorner: 32,
  /** A custom split row's inline amount box width and minimum touch height. */
  splitAmountBox: 88,
  inlineInput: 44,
} as const

/**
 * Stacking order: a sheet's corner buttons over its head, the top bar over the page, and sheets and
 * the wait while the account logs out over both.
 */
export const layer = { raised: 1, topBar: 2, overlay: 3 } as const

export const layout = {
  /** The top bar's inset from the safe area's top. Its sides are the page's (`usePageSides`). */
  topBarInset: 16,
  /** From the safe area's top to a page's first line, clear of the top bar. */
  pageInset: 80,
  /** From the safe area's top to a pushed page's first line, clear of its head pinned over it (`PinnedHead`), while the head is no taller than its button. */
  pinnedHeadInset: 84,
  /** A page's inset from the safe area's sides. */
  pageSide: 16,
  /**
   * The widest a page's column runs. A wider window, such as iPhone Duo's open display, centers the
   * column in it. It is the width Material caps its dialogs at.
   */
  column: 560,
} as const

/** A loading row's or balance's blocks, at the size of what they stand in for. */
export const skeleton = {
  title: { width: 130, height: 14 },
  time: { width: 90, height: 11 },
  amount: { width: 72, height: 14 },
  /** Wallet's balance figure. */
  balance: { width: 190, height: 44 },
  /** An investing asset's price on Invest. */
  price: { width: 140, height: 28 },
  /** A Shimmer's light, as a share of the Shimmer's width. */
  light: 0.5,
  /** A GlyphShimmer's light, as a share of the figure's width. */
  glyphLight: 0.55,
} as const

/** How long a motion runs, in ms. */
export const motion = {
  /** A skeleton giving way to what it stood in for. */
  crossFade: 300,
  /** The page dots' page fading into the next with Reduce Motion, in place of the slide. */
  pageFade: 180,
  /** A SegmentedControl's pill turning into a glass lens as a finger holds it, and back. */
  lensForm: 220,
  /** A Shimmer's light crossing it, and then resting off its far side before it crosses again. */
  shimmerSweep: 1500,
  shimmerRest: 500,
  /** A running notice's light crossing its foot. */
  noticeSweep: 1600,
  /** A GlyphShimmer's light crossing a figure, at an even pace and with no rest, as the web's. */
  glyphShimmer: 1400,
  /** The top bar's search opening over the page, and closing. */
  search: 250,
  /**
   * The search field's hints: how long its placeholder stays as the search opens, counted from the
   * tap, how long each line stays after that, and the roll from one line to the next.
   */
  searchHintFirst: 3000,
  searchHintHold: 2400,
  searchHintRoll: 400,
} as const

/** How a motion eases, as a cubic Bézier curve's control points. */
export const easing = {
  /** A Shimmer's light crossing: CSS's `ease-in-out`, as the web's crosses. */
  shimmer: [0.42, 0, 0.58, 1],
  /** iOS's keyboard sliding up or down, which what rides on it follows. */
  keyboard: [0.17, 0.59, 0.4, 0.77],
} as const

/** Sen, as four static instances of the web wallet's variable font. */
export const font = {
  regular: staticFonts[400].name,
  medium: staticFonts[500].name,
  semiBold: staticFonts[600].name,
  bold: staticFonts[700].name,
} as const

/** One of design-core's text styles, as React Native takes it. */
function text(name: TextStyleName) {
  const style: TextStyle = textStyles[name]
  return {
    fontFamily: staticFonts[style.weight].name,
    fontSize: style.size,
    ...(style.leading === undefined ? {} : { lineHeight: style.leading }),
    ...(style.letterSpacing === undefined ? {} : { letterSpacing: style.letterSpacing }),
  }
}

export const type = {
  hero: text("app-hero"),
  /** The hero size with no line height, for a figure that shrinks to fit its line. */
  heroFit: text("app-hero-fit"),
  cents: text("app-cents"),
  /** An amount a payment's outcome shows. */
  amount: text("app-amount"),
  landing: text("app-landing"),
  title: text("app-title"),
  /** A chat bubble's amount. */
  bubble: text("app-bubble"),
  wordmark: text("app-wordmark"),
  page: text("app-page"),
  section: text("app-section"),
  nav: text("app-nav"),
  cta: text("app-cta"),
  heading: text("app-heading"),
  lead: text("app-lead"),
  /** A filter chip's label; the chip that is on sets it bold. */
  chip: text("app-chip"),
  label: text("app-label"),
  input: text("app-input"),
  stage: text("app-stage"),
  body: text("app-body"),
  bodyMed: text("app-body-med"),
  bodyBold: text("app-body-bold"),
  field: text("app-field"),
  caption: text("app-caption"),
  captionMed: text("app-caption-med"),
  captionBold: text("app-caption-bold"),
  fine: text("app-fine"),
  fineMed: text("app-fine-med"),
  micro: text("app-micro"),
  nano: text("app-nano"),
} as const
