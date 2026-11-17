# The mobile design system

The app's tokens and the components its screens are built from. The design itself, which is the colors, gradients, shadows, spacing, radii, type, glyphs, fonts and the list of components, is `@obsidion/design-core`'s, a copy of the web design system's (`@obsidion/web-ds`) until web-ds draws from it after launch. The components are the app's own.

- `core` holds design-core's modules as `pnpm design:sync` copies them, and the same command copies Sen into `assets/fonts`. Never edit them here: change `packages/design/core`, then run `pnpm design:sync`. `design.test.ts` fails when a copy differs from the source. [The shared design source](../../../../docs/conventions/design-core.md) explains the package.

- `tokens.ts` holds the values that screens and components share, by the names the app uses, and takes the design's from `core`; `docs/Tokens.md` lists its groups.
- Each component has its own file, a story beside it (`<Name>.stories.tsx`) and a doc in `docs/<Name>.md`, in the web design system's format.
- `index.ts` exports them all. Code outside `ds` imports from its `index.ts` and nothing deeper.

## Rules

- A screen takes every color, font, spacing, radius, size and layer from the tokens. When it needs one the tokens lack, add a token named by what it styles.
- A piece of UI that a second screen needs, or that a screen would otherwise style by hand, becomes a component here, with its story and its doc, before a screen uses it. It goes into design-core's list of components first: `design.test.ts` fails on a component that `index.ts` exports and the list does not name.
- A color, gradient, shadow, spacing, radius, text style or glyph that the design lacks goes into design-core, not into `tokens.ts` as a value. A size or a layout value stays in `tokens.ts`.
- Components hold no wallet logic and import no code from outside `ds`; Backdrop, BrandLockup and Qr take their images from `assets/`. Their words come in as props, apart from a few labels such as Back and Close in their own `.copy.ts` files.

## Browse it

Storybook for React Native shows every component's stories on a simulator. Its UI needs react-native-reanimated, react-native-gesture-handler and react-native-worklets, so they are app dependencies and linked into every build, though the wallet uses none of them. A development build from before they were added has no Reanimated, so rebuild it first (`pnpm exec expo prebuild --platform ios --clean`, then `pnpm ios`), and start Metro once with `--clear` so its cache drops the old packages.

From `packages/mobile`, with a development build of the app installed:

```sh
pnpm storybook
```

Then open the app. While Metro runs this way the app shows Storybook in place of the wallet. Run `pnpm start` again to get the wallet back.

Metro writes `.rnstorybook/storybook.requires.ts` each time it starts this way. A new story file needs no other step.
