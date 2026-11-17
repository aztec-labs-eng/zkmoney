# The mobile design system

The app's tokens and the components its screens are built from. It started as a copy of the web wallet's phone UI and its design system (`@obsidion/web-ds`), and it now belongs to the app: the two may differ, and nothing keeps them in step.

- `tokens.ts` holds the values that screens and components share; `docs/Tokens.md` lists its groups.
- Each component has its own file, a story beside it (`<Name>.stories.tsx`) and a doc in `docs/<Name>.md`, in the web design system's format.
- `index.ts` exports them all. Code outside `ds` imports from its `index.ts` and nothing deeper.

## Rules

- A screen takes every color, font, spacing, radius, size and layer from the tokens. When it needs one the tokens lack, add a token named by what it styles.
- A piece of UI that a second screen needs, or that a screen would otherwise style by hand, becomes a component here, with its story and its doc, before a screen uses it.
- Components hold no wallet logic and import no code from outside `ds`; Backdrop, BrandLockup and Qr take their images from `assets/`. Their words come in as props, apart from a few labels such as Back and Close in their own `.copy.ts` files.

## Browse it

Storybook for React Native shows every component's stories on a simulator. Its UI needs react-native-reanimated, react-native-gesture-handler and react-native-worklets, so they are app dependencies and linked into every build, though the wallet uses none of them. A development build from before they were added has no Reanimated, so rebuild it first (`pnpm exec expo prebuild --platform ios --clean`, then `pnpm ios`), and start Metro once with `--clear` so its cache drops the old packages.

From `packages/mobile`, with a development build of the app installed:

```sh
pnpm storybook
```

Then open the app. While Metro runs this way the app shows Storybook in place of the wallet. Run `pnpm start` again to get the wallet back.

Storybook opens on Overview › All components. It shows every component under its name and its doc from `docs/`, each story drawn under its own name, and a row of buttons at the top that jumps to a group. The Overview folder also holds one overview per group. Stories that fill the screen, such as Sheet and TabBar, show in scaled-down phone frames. Tap a story's name to open it alone. The bar above a single story leads back to the overview at that component, and its arrows step through the stories in the navigator's order.

Metro writes `.rnstorybook/storybook.requires.ts` each time it starts this way. A new story file needs no other step: the overviews find it and its doc by themselves. A new group needs its name in `groups` in `.rnstorybook/catalog.ts`, which sets the navigator's order, and its own story in `.rnstorybook/Overview.stories.tsx`.
