# The shared design source

`@obsidion/design-core` (`packages/design-core`) is the one place the zk.money design is written down. The web design system `@obsidion/web-ds` and the mobile app's design system (`packages/mobile/src/ds`) draw from it. It holds the design as data. Each platform keeps its own components.

| Subpath | What it holds |
| --- | --- |
| `./tokens` | Colors, gradients, shadows, radii, spacing and text styles. Each token has a dark value and may have a light one. A value names another token as `{name}`. A token only one platform draws lists that platform. |
| `./icons` | Every glyph, as path data or SVG shapes, and the SF Symbol names that alias them. The phone set (`phoneIcons`) holds the glyphs that the web wallet exports from its phone Figma frames. |
| `./fonts` | Sen: the variable font the web serves, the static weights a native platform picks by name, and the license. The files are in `fonts/`. |
| `./avatars` | The avatar gradient palette and the hash that picks a pair from a tag. |
| `./components` | The inventory, which gives each component one name and its web and native exports. Also the status tones and the props each component's versions must take. |

The package has no dependencies. Its modules import one another's types only, so a front outside the workspace can copy them unchanged.

## Changing the design

1. Edit `packages/design-core/src`.
2. Run `pnpm --filter @obsidion/web-ds tokens:write`. It rewrites the `:root` rule, the light theme's rule and the `.zkm-type-*` classes in `packages/design-system/src/styles/styles.css`. Commit that file with the change.
3. Run `pnpm design:sync` in `packages/mobile`. The app is outside the workspace, so it cannot depend on the package. The command copies design-core's modules into `src/ds/core` and the static Sen fonts into `assets/fonts`, and the app commits the copies. Its `tokens.ts` gives the design's values the names its screens use, and its `Icon` draws design-core's glyphs.

A new component goes into the inventory first. A platform that exports a component the inventory does not name fails its tests.

## What fails when the fronts diverge

- `packages/design-system/test/designCore.test.ts` fails in any of these cases:
  - `styles.css` differs from what `tokens:write` would write.
  - Another stylesheet declares a `:root` rule.
  - Web-ds serves a different Sen file.
  - Web-ds exports a component that the inventory does not give the web, or misses one that it does.
- `packages/design-system/test/componentContracts.ts` fails web-ds's typecheck when a web component stops taking its contract's props.
- `packages/web-wallet/test/ui/brandFont.test.ts` fails when the font the wallet serves from `public/fonts` differs from design-core's.
- `packages/web-wallet/test/ui/phoneIcons.test.ts` fails when an SVG in `src/assets/phone` draws a glyph different from the phone set, or when either one has a glyph the other lacks.
- `packages/mobile/src/ds/design.test.ts` fails in any of these cases:
  - A copy in `src/ds/core` differs from design-core's source.
  - A font in `assets/fonts` differs from design-core's.
  - `src/ds/index.ts` exports a component that the inventory does not give the app, or misses one that it does.
- `packages/mobile/src/ds/contracts.ts` fails the app's typecheck when an app component stops taking its contract's props.
- design-core's own tests fail on a reference to no token, a reference cycle, a duplicate name, or an alias that names no glyph.
