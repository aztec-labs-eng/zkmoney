/**
 * The design's values, for every platform that draws it. A value is CSS syntax, which the web writes as a
 * custom property and React Native reads as a style value; `{name}` stands for another token's value.
 */

/** A platform that draws the design: the web, or the app's React Native. */
export type Platform = "web" | "native"

export const themes = ["dark", "light"] as const
export type Theme = (typeof themes)[number]

export interface Token {
  /** The dark theme's value. */
  readonly value: string
  /** The light theme's value, where it differs. */
  readonly light?: string
  /** What the token styles. */
  readonly note?: string
  /** A comment on the line above it. */
  readonly lead?: string
  /** The platforms that draw it: both, unless it names one. */
  readonly platforms?: readonly Platform[]
}

export interface TokenGroup {
  readonly title: string
  /** A comment above the light theme's first value from this group. */
  readonly lightNote?: string
  readonly tokens: Readonly<Record<string, Token>>
}

export const tokenGroups = [
  {
    title: "Brand",
    lightNote: "The 400 steps color links, bullets and focus rings, so light takes darker ones.",
    tokens: {
      "purple-500": { value: "#a000ff", note: "cardGradientStart / purpleAccent" },
      "purple-400": { value: "#ad33ff", light: "#8a1fd9", note: "Figma brand-primary-40" },
      "blue-500": { value: "#0099ff", note: "cardGradientEnd / cyanAccent" },
      "blue-400": { value: "#47b3ff", light: "#0a6cc2", note: "Figma brand-secondary-40" },
    },
  },
  {
    title: "Ink: the foreground channel. Translucent text, lines and fills mix it with an alpha.",
    tokens: {
      "ink-rgb": { value: "255, 255, 255", light: "27, 25, 48" },
      "ink": { value: "rgb({ink-rgb})" },
      "canvas-rgb": {
        value: "7, 7, 7",
        light: "244, 243, 249",
        lead: "The page's own color, for scrims and frosted bars over it.",
      },
    },
  },
  {
    title: "Surfaces",
    tokens: {
      "surface-canvas": { value: "#181818", light: "#f7f6fb", note: "AppTheme.background" },
      "surface-dark": {
        value: "#070707",
        light: "#f4f3f9",
        note: "AppTheme.surfaceDark — card/modal base, radial stop",
      },
      "surface-sheet": {
        value: "#212121",
        light: "#fbfbfe",
        note: "AppTheme.sheetSurface — bottom sheets",
      },
      "surface-card": {
        value: "rgba(255, 255, 255, 0.05)",
        light: "rgba(255, 255, 255, 0.8)",
        note: "AppTheme.cardSurface — cards, row groups",
      },
      "surface-faint": {
        value: "rgba(255, 255, 255, 0.03)",
        light: "rgba(255, 255, 255, 0.72)",
        note: "searchBar / sendFunds button bg",
      },
      "surface-strong": {
        value: "rgba(255, 255, 255, 0.2)",
        light: "rgba(255, 255, 255, 0.95)",
        note: "tabBarActive / addFunds button bg",
      },
      "surface-pink": {
        value: "rgba(230, 101, 126, 0.1)",
        light: "rgba(214, 52, 90, 0.08)",
        note: "AppTheme.pinkSurface — destructive fills",
      },
      "surface-track": {
        value: "#0f100f",
        light: "#e4e2ee",
        note: "progressTrackBackground / cardImagePlaceholder",
      },
      "surface-raised": {
        value: "#2c2c2c",
        light: "#ffffff",
        note: "menus, tooltips and chips over a sheet",
      },
      "surface-popover": { value: "#2b2b2b", light: "#ffffff", note: "dropdown lists" },
      "glass-tint": {
        value: "rgba(16, 16, 20, 0.35)",
        light: "rgba({ink-rgb}, 0.06)",
        note: 'under the "dark" capsule\'s glass',
      },
      "glass-secondary-tint": {
        value: "rgba(36, 36, 36, 0.75)",
        light: "rgba({ink-rgb}, 0.06)",
        note: 'the "secondary" capsule\'s charcoal glass',
      },
      "brand-disabled-base": {
        value: "#1a1a1a",
        light: "#ffffff",
        note: "under a disabled brand-gradient button's dimmed gradient",
      },
      "brand-disabled-text": { value: "rgba(255, 255, 255, 0.5)", light: "rgba({ink-rgb}, 0.45)" },
      "surface-pill": {
        value: "rgba({ink-rgb}, 0.1)",
        note: "a pill's and a glass disc's fill",
        platforms: ["native"],
      },
      "surface-label": {
        value: "rgba({ink-rgb}, 0.06)",
        note: "a small label capsule, such as the currency beside an amount",
        platforms: ["native"],
      },
      "surface-phone-menu": {
        value: "#131313",
        note: "the phone menu; the web wallet's shell.css draws it as a literal",
        platforms: ["native"],
      },
      "surface-top-bar": {
        value: "rgba(29, 10, 58, 0.9)",
        note: "the app's top bar once a page scrolls under it; the web blurs a thinner fill",
        platforms: ["native"],
      },
      "surface-overlay": {
        value: "rgba({canvas-rgb}, 0.65)",
        note: "the dimmed page under a sheet or the menu",
        platforms: ["native"],
      },
      "surface-qr": { value: "#141413", note: "a QR code's dark modules", platforms: ["native"] },
      "surface-white": {
        value: "#ffffff",
        note: "a QR code's light modules, and glyphs on the brand gradient",
        platforms: ["native"],
      },
      "surface-aztec-mark": {
        value: "#141900",
        note: "the disc behind Aztec's symbol, its brand ink",
      },
    },
  },
  {
    title: "Shadows",
    tokens: {
      "shadow-raised": {
        value: "0 0 #0000",
        light: "0 8px 24px -8px rgba(60, 40, 120, 0.12)",
        note: "cards and controls lifted off the canvas",
      },
      "shadow-tabbar": {
        value: "0 -4px 7.5px 6px rgba(0, 0, 0, 0.5)",
        light: "0 -4px 16px rgba(60, 40, 120, 0.08)",
      },
      "shadow-focus": {
        value: "0 0 8px 2px rgba(255, 255, 255, 0.15)",
        note: "the glow around a search field with focus",
        platforms: ["native"],
      },
      "shadow-row-rim": {
        value: "inset 0 0 0 1px rgba(255, 255, 255, 0.1)",
        note: "the inner rim of an activity row and its neutral action",
        platforms: ["native"],
      },
      "shadow-badge": {
        value: "0 0 5px rgba(0, 0, 0, 0.1)",
        note: "the haze around a status badge",
        platforms: ["native"],
      },
      "shadow-chip": {
        value: "0 0 10.9px 3px rgba(0, 0, 0, 0.1)",
        note: "the haze around a filter chip",
        platforms: ["native"],
      },
    },
  },
  {
    title: "On-brand foreground: the same in every theme (see zkm-on-brand)",
    tokens: {
      "on-brand-ink-rgb": { value: "255, 255, 255" },
      "on-brand-text-primary": { value: "#fdfdfd" },
      "on-brand-text-secondary": { value: "#bfc2d7" },
      "on-brand-blue-400": { value: "#47b3ff", note: "focus rings inside such a fill" },
    },
  },
  {
    title: "Text",
    tokens: {
      "text-primary": { value: "#fdfdfd", light: "#1b1930", note: "AppTheme.primaryText" },
      "text-secondary": { value: "#bfc2d7", light: "#5d5b74", note: "AppTheme.secondaryText" },
      "text-tab-inactive": { value: "#c7cdea", light: "#5d5b74", note: "AppTheme.inactiveTabText" },
      "text-muted": { value: "#8b8fa8", light: "#625f7a", note: "finished and upcoming steps" },
    },
  },
  {
    title: "Semantic accents; the -rgb channels tint fills with an alpha",
    tokens: {
      "accent-gold-rgb": { value: "238, 208, 78", light: "143, 100, 0" },
      "accent-gold": {
        value: "rgb({accent-gold-rgb})",
        lead: "warning / awaiting: status text and gold surfaces",
      },
      "accent-warning": {
        value: "#dec971",
        light: "#805900",
        note: 'Figma "warning": alert glyphs and gold text actions',
      },
      "accent-violet": { value: "#b99cff", light: "#6b46d6", note: "the step in progress" },
      "accent-green-rgb": { value: "86, 231, 157", light: "6, 112, 66" },
      "accent-green": { value: "rgb({accent-green-rgb})", note: "success / credit" },
      "accent-pink-rgb": { value: "254, 112, 139", light: "184, 36, 74" },
      "accent-pink": { value: "rgb({accent-pink-rgb})", note: "destructive / error" },
      "accent-amber": { value: "#f5a524", light: "#a85f00", note: "tx-race: mined despite cancel" },
      "accent-bluegrey": { value: "#7aa8c7", light: "#3c6a8a", note: "tx-race: informational" },
      "accent-yellow": { value: "#f5d547", light: "#8a6a00", note: "payment warnings" },
      "accent-orange": { value: "#ee9b4e", light: "#a3560f", note: "in progress: pending badges" },
    },
  },
  {
    title: "Borders",
    tokens: {
      "border-hairline": { value: "rgba({ink-rgb}, 0.08)", note: "AppTheme.divider" },
      "border-solid": { value: "#303030", light: "#e1dfea" },
      "border-glass": {
        value: "rgba({ink-rgb}, 0.07)",
        note: "the rim of a glass panel, tile or round button",
        platforms: ["native"],
      },
      "border-tile": {
        value: "rgba({ink-rgb}, 0.06)",
        note: "the rim of a card, a quick action tile and the search results",
        platforms: ["native"],
      },
      "border-divider": {
        value: "rgba({ink-rgb}, 0.1)",
        note: "a rule between rows",
        platforms: ["native"],
      },
      "border-hint": {
        value: "rgba({ink-rgb}, 0.15)",
        note: "the dashed rim of a hint row",
        platforms: ["native"],
      },
      "border-focus": {
        value: "rgba({ink-rgb}, 0.3)",
        note: "a search field's rim while it has focus",
        platforms: ["native"],
      },
    },
  },
  {
    title: "Gradients",
    tokens: {
      "gradient-brand": {
        value: "linear-gradient(90deg, #a000ff 0%, #0099ff 100%)",
        note: "purpleCyanGradient",
      },
      "gradient-title": {
        value: "linear-gradient(52deg, #ffffff 30.5%, #f0f0f0 69.5%)",
        light: "linear-gradient(52deg, #1b1930 30.5%, #2d2a48 69.5%)",
        note: "titleTextGradient",
      },
      "gradient-icon": {
        value: "linear-gradient(to top, #ffffff 0%, #cacaca 71.2%)",
        light: "linear-gradient(to top, #1b1930 0%, #4a4766 71.2%)",
        note: "iconGradient",
      },
      "gradient-bg": {
        value:
          "linear-gradient(to top, {surface-dark} 0%, {surface-dark} 35%, #0d0b17 55%, #1a1046 75%, #2e1865 90%, #3b1d84 100%)",
        light:
          "linear-gradient(to top, #f4f3f9 0%, #f4f3f9 35%, #eee8fb 60%, #e5dbfa 85%, #dccdf8 100%)",
        note: "backgroundGradient",
      },
      "gradient-bg-launch": {
        value:
          "linear-gradient(to bottom, {surface-dark} 0%, {surface-dark} 35%, #0d0b17 55%, #1a1046 75%, #2e1865 90%, #3b1d84 100%)",
        light:
          "linear-gradient(to bottom, #f4f3f9 0%, #f4f3f9 35%, #eee8fb 60%, #e5dbfa 85%, #dccdf8 100%)",
      },
      "gradient-brand-off": {
        value: "linear-gradient(90deg, rgba(160, 0, 255, 0.3) 0%, rgba(0, 153, 255, 0.3) 100%)",
        note: "the brand gradient at a disabled button's opacity",
        platforms: ["native"],
      },
      "gradient-avatar": {
        value: "linear-gradient(135deg, #fe708b 0%, #a000ff 100%)",
        note: "a person's disc with no tag to pick its colors",
        platforms: ["native"],
      },
      "spinner-start": {
        value: "#7C3AED",
        note: "the gradient spinner's first stop",
        platforms: ["native"],
      },
      "spinner-end": {
        value: "#2D6BFF",
        note: "the gradient spinner's last stop",
        platforms: ["native"],
      },
    },
  },
  {
    title: "Radii",
    tokens: {
      "radius-4": { value: "4px" },
      "radius-8": { value: "8px", platforms: ["native"] },
      "radius-12": { value: "12px", note: "default card radius (.cardContainer)" },
      "radius-16": { value: "16px" },
      "radius-22": { value: "22px", platforms: ["native"] },
      "radius-24": { value: "24px", platforms: ["native"], note: "a sheet's top corners" },
      "radius-32": { value: "32px" },
      "radius-full": { value: "9999px" },
    },
  },
  {
    title: "Spacing scale",
    tokens: {
      "space-2": { value: "2px", platforms: ["native"] },
      "space-4": { value: "4px" },
      "space-6": { value: "6px", platforms: ["native"] },
      "space-8": { value: "8px" },
      "space-10": { value: "10px", platforms: ["native"] },
      "space-12": { value: "12px" },
      "space-16": { value: "16px" },
      "space-20": { value: "20px", platforms: ["native"] },
      "space-24": { value: "24px" },
      "space-32": { value: "32px" },
      "space-40": { value: "40px", platforms: ["native"] },
    },
  },
  {
    title: "Type",
    tokens: {
      "font-display": {
        value: '"Sen", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      },
      "font-body": {
        value: '"Sen", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      },
    },
  },
  {
    title:
      'The redesign: the app\'s colors in the mobile artboards of the Paper file "Web Wallet · NEW"',
    lightNote: "The light mobile artboards: a white page, pale gray tiles and darker tones.",
    tokens: {
      "surface-page": {
        value: "#1e1e1e",
        light: "#fdfdfd",
        note: "a page, a sheet and the top bar once a page scrolls under it",
        platforms: ["native"],
      },
      "surface-tile": {
        value: "#292929",
        light: "#f4f4f6",
        note: "a card, a row, a field, a round button, the tab bar and the menu",
        platforms: ["native"],
      },
      "surface-control": {
        value: "#3c3c3c",
        light: "#e8e8eb",
        note: "a secondary button, a chip, an initial's disc, a sheet's rim and a rule",
        platforms: ["native"],
      },
      "surface-page-film": {
        value: "#1d1d20",
        light: "#fcfcfc",
        lead: "Film and Fine: grain over the page, which the app's Settings offer beside the flat page above. Each page value is its grain's average, which a sheet draws flat.",
        note: "Film's page: a grain on a 1-point grid",
        platforms: ["native"],
      },
      "surface-tile-film": { value: "#28282c", light: "{surface-tile}", platforms: ["native"] },
      "surface-control-film": {
        value: "#3b3b40",
        light: "{surface-control}",
        platforms: ["native"],
      },
      "surface-page-fine": {
        value: "#1a1a1d",
        light: "#fbfbfb",
        note: "Fine's page: a grain of one device pixel",
        platforms: ["native"],
      },
      "surface-tile-fine": { value: "#27272b", light: "{surface-tile}", platforms: ["native"] },
      "surface-control-fine": {
        value: "#3a3a3f",
        light: "{surface-control}",
        platforms: ["native"],
      },
      "surface-launch": {
        value: "#1c1c1e",
        light: "#fcfcfc",
        note: "the launch screen: the average of the flat, Film and Fine pages, so each takes over from it with the least change",
        platforms: ["native"],
      },
      "skeleton-light": {
        value: "rgba(255, 255, 255, 0.1)",
        light: "rgba(255, 255, 255, 0.8)",
        note: "the light a loading block's shimmer sweeps across it; the web's cards-modals.css draws it as a literal",
        platforms: ["native"],
      },
      "text-strong": {
        value: "#fdfdfd",
        light: "#1d1e21",
        note: "text, a title and an icon on a page",
        platforms: ["native"],
      },
      "text-subtle": {
        value: "#949494",
        light: "#6a6b71",
        note: "secondary text, a placeholder and an idle icon",
        platforms: ["native"],
      },
      "accent-good": {
        value: "#56e79d",
        light: "#178a4f",
        note: "an amount that came in, and a payment that landed",
        platforms: ["native"],
      },
      "border-active": {
        value: "#5762ea",
        note: "a focused field's rim, and the flat color under the action gradient",
        platforms: ["native"],
      },
      "text-link": {
        value: "#8986fe",
        light: "#5762ea",
        note: "a link's words, such as Set custom amounts: the web's link gradient, flat",
        platforms: ["native"],
      },
      "gradient-action": {
        value: "linear-gradient(90deg, #6656eb 0%, #4a6be8 100%)",
        note: "the main action, the tab that is on, and an option's mark",
        platforms: ["native"],
      },
      "surface-scrim": {
        value: "rgba(0, 0, 0, 0.6)",
        note: "the page under a sheet",
        platforms: ["native"],
      },
      "surface-glass-shade": {
        value: "#000000",
        light: "{surface-page-film}",
        note: "tints Liquid Glass under a muted line, at an alpha that suits the iOS version",
        platforms: ["native"],
      },
      "shadow-float": {
        value: "0 8px 24px rgba(0, 0, 0, 0.4)",
        note: "the lift of the tab bar and the menu off the page",
        platforms: ["native"],
      },
      "surface-dock": {
        value: "{surface-tile-film}",
        light: "#ffffff",
        note: "the search dock's buttons, field, tabs and card over the page",
        platforms: ["native"],
      },
      "shadow-dock": {
        value: "{shadow-float}",
        light: "0 8px 24px rgba(0, 0, 0, 0.12)",
        note: "the lift of the search dock's buttons, field, tabs and card off the page",
        platforms: ["native"],
      },
      "gradient-dock-fade": {
        value: "linear-gradient(180deg, {surface-page-film}00 0%, {surface-page-film} 55%)",
        light: "linear-gradient(180deg, {surface-page-film}00 0%, {surface-page-film} 55%)",
        note: "the page fading into Film's page color under the search dock",
        platforms: ["native"],
      },
      "tone-credit-fill": {
        value: "#1e3b2b",
        light: "#d5f0e0",
        note: "the disc of an activity row whose funds came in",
        platforms: ["native"],
      },
      "tone-credit-glyph": { value: "#6fd49c", light: "#1c7a47", platforms: ["native"] },
      "tone-pending-fill": {
        value: "#23324d",
        light: "#d9e6fc",
        note: "the disc of an activity row still on its way, and its badge",
        platforms: ["native"],
      },
      "tone-pending-glyph": { value: "#8db0f5", light: "#2f5bb7", platforms: ["native"] },
      "tone-pending-badge": { value: "#3b6fd9", platforms: ["native"] },
      "tone-failed-fill": {
        value: "#45282a",
        light: "#fadcdc",
        note: "the disc of an activity row that failed and its badge, and a failure's callout tile",
        platforms: ["native"],
      },
      "tone-failed-glyph": { value: "#f08c8c", light: "#a93232", platforms: ["native"] },
      "tone-failed-badge": { value: "#c93636", platforms: ["native"] },
      "tone-warn-fill": {
        value: "#3b3725",
        light: "#fbebcf",
        note: "a callout's tile, for something that waits or can be tried again",
        platforms: ["native"],
      },
      "tone-warn-glyph": { value: "#eed04e", light: "#8f5a06", platforms: ["native"] },
      "tone-tint-control": {
        value: "rgba(255, 255, 255, 0.12)",
        light: "rgba(255, 255, 255, 0.8)",
        note: "a button on a red or amber callout's tile",
        platforms: ["native"],
      },
    },
  },
] as const satisfies readonly TokenGroup[]

type Group = (typeof tokenGroups)[number]
export type TokenName = Group extends infer G
  ? G extends { tokens: infer T }
    ? keyof T & string
    : never
  : never

export const tokens = Object.fromEntries(
  tokenGroups.flatMap((group) => Object.entries(group.tokens)),
) as Record<TokenName, Token>

/** Whether `platform` draws an entry that names its platforms, or names none. */
export const drawnOn = (entry: { readonly platforms?: readonly Platform[] }, platform: Platform) =>
  !entry.platforms || entry.platforms.includes(platform)

const reference = /\{([a-z0-9-]+)\}/g

/** The names a value refers to. */
export const references = (value: string) =>
  [...value.matchAll(reference)].map((match) => match[1]!)

/** Every token's value in `theme`, with each reference replaced by the value it names. */
export function themeValues(theme: Theme = "dark"): Record<TokenName, string> {
  const raw = (name: string) => {
    const token = (tokens as Record<string, Token | undefined>)[name]
    if (!token) throw new Error(`No token named ${name}`)
    return theme === "light" && token.light !== undefined ? token.light : token.value
  }
  const resolve = (name: string, seen: readonly string[]): string => {
    if (seen.includes(name))
      throw new Error(`Tokens refer to each other: ${[...seen, name].join(" -> ")}`)
    return raw(name).replace(reference, (_, inner: string) => resolve(inner, [...seen, name]))
  }
  return Object.fromEntries(Object.keys(tokens).map((name) => [name, resolve(name, [])])) as Record<
    TokenName,
    string
  >
}

/** A length token's value in pixels, or points on a phone. */
export function px(value: string): number {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value)
  if (!match) throw new Error(`Not a length in px: ${value}`)
  return Number(match[1])
}

export type FontToken = Extract<TokenName, `font-${string}`>

export interface TextStyle {
  readonly font: FontToken
  /** In px, or points on a phone. */
  readonly size: number
  readonly weight: 400 | 500 | 600 | 700
  /** The line's height as a multiple of the size. */
  readonly lineHeight?: number
  /** The line's height in px, or points on a phone. */
  readonly leading?: number
  readonly letterSpacing?: number
  readonly note?: string
  readonly platforms?: readonly Platform[]
}

/**
 * The type ramp. The web's styles are its zkm-type classes; the app's, prefixed `app-`, set its screens, which
 * copy the web wallet's own sizes. One ramp for both is the redesign's to make.
 */
export const textStyles = {
  "hero": { font: "font-display", size: 50, weight: 600, lineHeight: 1.15, platforms: ["web"] },
  "display": { font: "font-display", size: 32, weight: 600, lineHeight: 1.15, platforms: ["web"] },
  "title-md": { font: "font-display", size: 24, weight: 600, lineHeight: 1.2, platforms: ["web"] },
  "title-sm": { font: "font-display", size: 20, weight: 600, lineHeight: 1.2, platforms: ["web"] },
  "section": { font: "font-display", size: 18, weight: 600, lineHeight: 1.25, platforms: ["web"] },
  "section-med": {
    font: "font-display",
    size: 18,
    weight: 500,
    lineHeight: 1.25,
    platforms: ["web"],
  },
  "card-title": {
    font: "font-display",
    size: 16,
    weight: 600,
    lineHeight: 1.25,
    platforms: ["web"],
  },
  "card-title-med": {
    font: "font-display",
    size: 16,
    weight: 500,
    lineHeight: 1.25,
    platforms: ["web"],
  },
  "body": { font: "font-body", size: 14, weight: 400, lineHeight: 1.45, platforms: ["web"] },
  "body-med": { font: "font-body", size: 14, weight: 500, lineHeight: 1.45, platforms: ["web"] },
  "body-semi": { font: "font-body", size: 14, weight: 600, lineHeight: 1.45, platforms: ["web"] },
  "body-sm": { font: "font-body", size: 13, weight: 400, lineHeight: 1.4, platforms: ["web"] },
  "caption": { font: "font-body", size: 12, weight: 400, lineHeight: 1.35, platforms: ["web"] },
  "caption-med": { font: "font-body", size: 12, weight: 500, lineHeight: 1.35, platforms: ["web"] },
  "micro": { font: "font-body", size: 11, weight: 400, lineHeight: 1.35, platforms: ["web"] },
  "app-hero": {
    font: "font-body",
    size: 48,
    weight: 600,
    leading: 58,
    note: "the balance's dollars",
    platforms: ["native"],
  },
  "app-hero-fit": {
    font: "font-body",
    size: 48,
    weight: 600,
    note: "the hero size with no line height, for a figure that shrinks to fit its line",
    platforms: ["native"],
  },
  "app-cents": {
    font: "font-body",
    size: 17,
    weight: 600,
    note: "the balance's cents, inside their dollars' line. No line height, because Android gives a nested span's line height to its whole line",
    platforms: ["native"],
  },
  "app-amount": {
    font: "font-body",
    size: 48,
    weight: 700,
    leading: 56,
    note: "the amount a payment is for, and the one it sent",
    platforms: ["native"],
  },
  "app-landing": {
    font: "font-body",
    size: 24,
    weight: 700,
    leading: 31,
    letterSpacing: 0.3,
    note: "the title of a page with no shell, such as the landing",
    platforms: ["native"],
  },
  "app-title": {
    font: "font-body",
    size: 24,
    weight: 600,
    leading: 31,
    note: "a sheet's title",
    platforms: ["native"],
  },
  "app-bubble": {
    font: "font-body",
    size: 24,
    weight: 500,
    leading: 36,
    note: "a chat bubble's amount",
    platforms: ["native"],
  },
  "app-wordmark": {
    font: "font-body",
    size: 24,
    weight: 400,
    leading: 30,
    letterSpacing: -0.6,
    platforms: ["native"],
  },
  "app-page": {
    font: "font-body",
    size: 20,
    weight: 600,
    leading: 26,
    note: "a page's title, beside its back button",
    platforms: ["native"],
  },
  "app-section": {
    font: "font-body",
    size: 18,
    weight: 600,
    leading: 22,
    note: "the title over a part of a page, such as Activity",
    platforms: ["native"],
  },
  "app-cta": {
    font: "font-body",
    size: 16,
    weight: 500,
    leading: 20,
    note: "a button's label",
    platforms: ["native"],
  },
  "app-heading": {
    font: "font-body",
    size: 16,
    weight: 600,
    leading: 21,
    note: "a card's title",
    platforms: ["native"],
  },
  "app-lead": { font: "font-body", size: 16, weight: 400, leading: 24, platforms: ["native"] },
  "app-label": {
    font: "font-body",
    size: 16,
    weight: 600,
    leading: 19,
    note: "a row's title and its amount",
    platforms: ["native"],
  },
  "app-stage": {
    font: "font-body",
    size: 15,
    weight: 500,
    leading: 18,
    note: "the word over the balance, and a step in progress",
    platforms: ["native"],
  },
  "app-nav": {
    font: "font-body",
    size: 14,
    weight: 600,
    leading: 20,
    note: "a menu's item, the tab that is on, and a segment's label",
    platforms: ["native"],
  },
  "app-chip": {
    font: "font-body",
    size: 14,
    weight: 500,
    leading: 20,
    note: "a filter chip's label",
    platforms: ["native"],
  },
  "app-input": { font: "font-body", size: 14, weight: 500, platforms: ["native"] },
  "app-body": { font: "font-body", size: 14, weight: 400, leading: 20, platforms: ["native"] },
  "app-body-med": { font: "font-body", size: 14, weight: 500, leading: 20, platforms: ["native"] },
  "app-body-bold": { font: "font-body", size: 14, weight: 600, leading: 18, platforms: ["native"] },
  "app-caption": {
    font: "font-body",
    size: 13,
    weight: 400,
    leading: 16,
    note: "the line under a row's title",
    platforms: ["native"],
  },
  "app-field": {
    font: "font-body",
    size: 12,
    weight: 500,
    leading: 18,
    note: "a field's label",
    platforms: ["native"],
  },
  "app-caption-med": {
    font: "font-body",
    size: 12,
    weight: 500,
    leading: 16,
    platforms: ["native"],
  },
  "app-caption-bold": {
    font: "font-body",
    size: 12,
    weight: 600,
    leading: 16,
    platforms: ["native"],
  },
  "app-fine": { font: "font-body", size: 12, weight: 400, leading: 16, platforms: ["native"] },
  "app-fine-med": { font: "font-body", size: 11, weight: 600, leading: 13, platforms: ["native"] },
  "app-micro": {
    font: "font-body",
    size: 11,
    weight: 400,
    leading: 14,
    note: "a notification's time",
    platforms: ["native"],
  },
  "app-nano": {
    font: "font-body",
    size: 10,
    weight: 400,
    leading: 14,
    note: "the way in's terms and privacy policy links",
    platforms: ["native"],
  },
} as const satisfies Record<string, TextStyle>

export type TextStyleName = keyof typeof textStyles
