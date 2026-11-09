---
title: Color themes
---

# Color themes

The web wallet draws every color from the design system's CSS tokens. `:root` in `packages/design-system/src/styles/styles.css` holds the dark theme, which is the default. A theme redefines the tokens under `:root[data-theme="<name>"]`, and `<html data-theme>` selects it.

## How components use the tokens

- **Foreground.** Translucent text, lines and fills use the ink channel: `rgba(var(--ink-rgb), 0.1)`. Solid foreground uses `var(--ink)`, `var(--text-primary)` or `var(--text-secondary)`.
- **Surfaces.** Fills use a `--surface-*` token, and scrims or frosted bars use `rgba(var(--canvas-rgb), A)`.
- **Accents.** Text uses `var(--accent-green)`, and tints use the channel: `rgba(var(--accent-green-rgb), 0.1)`. Gold and pink work the same way.
- **Elevation.** Cards and controls add `var(--shadow-raised)` to their `box-shadow`. The dark theme sets it to an empty shadow.
- **Fixed fills.** A brand gradient, tooltip or toast keeps its fill in every theme, so its contents keep the dark theme's foreground. Give the element the `zkm-on-brand` class, or list its class in the on-brand rule in `styles.css` or at the top of the wallet's `shell.css`. The `--on-brand-*` tokens hold those values.

Do not write a color literal for something that should change with the theme. A literal is correct only for a fill that is the same in every theme, such as a QR code's white tile, an avatar or the brand mark.

## Add a theme

1. Add `<name>` to `THEMES` in `packages/web-wallet/src/platform/storage/theme.ts`.
2. Add `packages/design-system/src/styles/theme-<name>.css` with a `:root[data-theme="<name>"]` block that sets `color-scheme` and the color tokens, and import it at the top of `styles.css`. `theme-light.css` is the example.
3. Add a `:root[data-theme="<name>"]` block of `--boot-*` colors to `packages/web-wallet/index.html`. The boot screen paints before the app's styles load.
4. Give the theme a label in the `theme` copy in `AppShell.copy.ts` and an icon in `THEME_ICONS` in `AppShell.tsx`. The theme button, in the top bar or a phone's menu, steps through `THEMES`.
5. If the theme needs background art, add `packages/web-wallet/src/ui/theme-<name>.css` and import it at the top of `shell.css`.

The saved choice lives in `localStorage` under `webwallet.theme`, one of `DEVICE_STORAGE_KEYS`, because `index.html` reads it before any database opens.
