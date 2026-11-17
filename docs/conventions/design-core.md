# The shared design source

`@obsidion/design-core` (`packages/design/core`) holds the zk.money design as data, for every front to share. The mobile app's design system (`packages/mobile/src/ds`) draws from it. It began as a copy of the web design system's (`@obsidion/web-ds`) tokens, text styles, glyphs, fonts and avatar palette. Until launch, web-ds keeps its own copy and does not read this package. After launch, a convergence PR points web-ds at it, deletes the web's copy and moves web-ds to `packages/design/web`, so `packages/design` holds every design package. Each platform keeps its own components.

| Subpath | What it holds |
| --- | --- |
| `./tokens` | Colors, gradients, shadows, radii, spacing and text styles. Each token has a dark value and may have a light one. A value names another token as `{name}`. A token only one platform draws lists that platform. |
| `./icons` | Every glyph, as path data or SVG shapes, and the SF Symbol names that alias them. The phone set (`phoneIcons`) holds the glyphs that the web wallet exports from its phone Figma frames. |
| `./fonts` | Sen: the variable font the web serves, the static weights a native platform picks by name, and the license. The files are in `fonts/`. |
| `./avatars` | The avatar gradient palette and the hash that picks a pair from a tag. |
| `./components` | The inventory, which gives each component one name and its web and native exports. Also the status tones and the props each component's versions must take. |

The package has no dependencies. Its modules import one another's types only, so a front outside the workspace can copy them unchanged.

## Changing the design

1. Edit `packages/design/core/src`.
2. Run `pnpm design:sync` in `packages/mobile`. The app is outside the workspace, so it cannot depend on the package. The command copies design-core's modules into `src/ds/core` and the static Sen fonts into `assets/fonts`, and the app commits the copies. Its `tokens.ts` gives the design's values the names its screens use, and its `Icon` draws design-core's glyphs.

A new component goes into the inventory first. A front that draws this package fails its tests on a component it exports that the inventory does not name.

Until the convergence, a change to the web's design does not reach this package. Make the same change here by hand, or the fronts drift apart.

## What fails

- `packages/mobile/src/ds/design.test.ts` fails in any of these cases:
  - A copy in `src/ds/core` differs from design-core's source.
  - A font in `assets/fonts` differs from design-core's.
  - `src/ds/index.ts` exports a component that the inventory does not give the app, or misses one that it does.
- `packages/mobile/src/ds/contracts.ts` fails the app's typecheck when an app component stops taking its contract's props.
- design-core's own tests fail on a reference to no token, a reference cycle, a duplicate name, or an alias that names no glyph.
- Nothing compares this package with web-ds until the convergence.
