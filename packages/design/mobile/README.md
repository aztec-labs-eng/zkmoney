# The mobile design system

The mobile app's design system, `@obsidion/mobile-ds`: the tokens and the components its screens are
built from. The design itself, which is the colors, gradients, shadows, spacing, radii, type,
glyphs, fonts and the list of components, is `@obsidion/design-core`'s, a copy of the web design
system's (`@obsidion/web-ds`) until web-ds draws from it after launch. The components are the app's
own.

It is a member of the app's own pnpm root (`packages/mobile`), not the monorepo's, because React
Native installs only there. Install from `packages/mobile`. It asks for the exact React, React
Native and library versions the app ships, so it typechecks against them, and the app's
`test/design.test.ts` fails when they differ. The app's Metro compiles this folder and resolves every
package it imports from the app, so the bundle holds one copy of each. From `packages/mobile`,
`pnpm -r typecheck` and `pnpm -r test` check the app and this package together.

- It imports design-core's modules from `../core/src`, and the app embeds design-core's static Sen
  fonts from `../core/fonts`. Change the design in `packages/design/core`.
  [The shared design source](../../../internal-docs/conventions/design-core.md) explains the package.
- `tokens.ts` holds the values that screens and components share, by the names the app uses, and
  takes the design's from design-core; `docs/Tokens.md` lists its groups.
- Each component has its own file, a story beside it (`<Name>.stories.tsx`) and a doc in
  `docs/<Name>.md`, in the web design system's format.
- `index.ts` exports them all. The app imports `@obsidion/mobile-ds` and nothing deeper.
- `haptics.ts` plays the app's haptics: `haptic(kind)` after a tap's action or as a drag crosses a
  choice, and `useHaptic(key, kind)` for a moment a Store drives, once for each key. `hapticPlay.ts`
  gives each haptic one meaning, success, failure, caught, held or crossed, plus a switch on Android.
  iOS plays UIKit's feedback generators and Android its `HapticFeedbackConstants`, so both follow the
  phone's haptics setting. Android plays nothing below a constant's API level, and neither plays while
  the app is in the background.

## Rules

- A screen takes every color, font, spacing, radius, size and layer from the tokens. When it needs
  one the tokens lack, add a token named by what it styles.
- A color comes from the palette of the phone's appearance, through `usePalette` or `themedStyles`,
  so it changes when the phone switches between light and dark. `docs/Tokens.md` shows how.
- A piece of UI that a second screen needs, or that a screen would otherwise style by hand, becomes
  a component here, with its story and its doc, before a screen uses it. It goes into design-core's
  list of components first: `design.test.ts` fails on a component that `index.ts` exports and the
  list does not name.
- A color, gradient, shadow, spacing, radius, text style or glyph that the design lacks goes into
  design-core, not into `tokens.ts` as a value. A size or a layout value stays in `tokens.ts`.
- Components hold no wallet logic and import no code from the app; BrandLockup, Qr and TabBar
  take their images from this folder's `assets/`. Their words come in as props, apart from a few
  labels such as Back, Close and Drag handle in their own `.copy.ts` files.

## Browse it

Storybook for React Native shows every component's stories on a simulator. Its UI needs
react-native-reanimated, react-native-gesture-handler and react-native-worklets, so they are app
dependencies and linked into every build. A development build from before they were added has no
Reanimated, so rebuild it first (`pnpm exec expo prebuild --platform ios --clean`, then `pnpm ios`),
and start Metro once with `--clear` so its cache drops the old packages. TabBar is
react-native-screens' native tabs, so a build from before it has the same need.

From `packages/mobile`, with a development build of the app installed:

```sh
pnpm storybook
```

Then open the app. While Metro runs this way the app shows Storybook in place of the wallet. Run
`pnpm start` again to get the wallet back.

Storybook opens on Overview › All components. It shows every component under its name and its doc
from `docs/`, each story drawn under its own name, and a row of buttons at the top that jumps to a
group. The Overview folder also holds one overview per group. Stories that fill the screen, such as
TabBar, show in scaled-down phone frames. Sheet is the system's own sheet, so its stories open it
from a button. Tap a story's name to open it alone. The bar above a single story leads back to the
overview at that component, and its arrows step through the stories in the navigator's order.

Metro writes `.rnstorybook/storybook.requires.ts` each time it starts this way. A new story file
needs no other step: the overviews find it and its doc by themselves. A new group needs its name in
`groups` in the app's `.rnstorybook/catalog.ts`, which sets the navigator's order, and its own story
in `.rnstorybook/Overview.stories.tsx`.
