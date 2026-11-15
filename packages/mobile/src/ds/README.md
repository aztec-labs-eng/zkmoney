# The mobile design system

The app's tokens and the components its screens are built from. It started as a copy of the web wallet's phone UI and its design system (`@obsidion/web-ds`), and it now belongs to the app: the two may differ, and nothing keeps them in step.

- `tokens.ts` holds every color, gradient, shadow, spacing, radius, size, font and type style.
- Each component has its own file, a story beside it (`<Name>.stories.tsx`) and a doc in `docs/<Name>.md`, in the web design system's format.
- `index.ts` exports them all. Screens import from `./ds` and nothing deeper.

## Rules

- A screen takes every color, font, spacing, radius and size from the tokens. When it needs one the tokens lack, add a token named by what it styles.
- A piece of UI that a second screen needs, or that a screen would otherwise style by hand, becomes a component here, with its story and its doc, before a screen uses it.
- Components hold no wallet logic and import nothing from outside `ds`. Their words come in as props, apart from a few labels such as Back and Close in their own `.copy.ts` files.

## Browse it

Storybook for React Native shows every component's stories on a simulator. From `packages/mobile`, with a development build of the app installed:

```sh
pnpm storybook
```

Then open the app. While Metro runs this way the app shows Storybook in place of the wallet. Run `pnpm start` again to get the wallet back.

Metro writes `.rnstorybook/storybook.requires.ts` each time it starts this way. A new story file needs no other step.
