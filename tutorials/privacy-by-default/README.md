# Privacy by default

A 12-second brand ident for zk.money, rendered at 1080×1920 (9:16), 60 fps, H.264 High, with stereo 48 kHz AAC. `privacy-by-default.mp4` is the master; `preview-540p.mp4` is the review copy; `poster.png` shows the masked card.

| Time | Sequence |
| --- | --- |
| 0–3 | Purple/blue aurora with glass icon pills settling into a loose orbit |
| 3–6 | A glass card rises; the balance and arriving receipt both show the masked placeholder `$....` |
| 6–9 | The eye-off glyph traces automatically, digits soften into dots, and the receipt resolves to the check-seal; “Private by default.” holds |
| 9–12 | Stationary zk.money wordmark, “Your money, private by default.”, and launch.zk.money |

The only copy is the supplied three end/brand lines plus the approved masked currency placeholder `$....`. There are no numeric balances, names, addresses, or tags. This is conceptual brand motion, not a recording of live wallet behavior or a claim that masking the display itself creates financial privacy. No accounts, transfers, analytics, or external services are touched.

## Brand sources

The renderer reads the actual wallet, coins, at, link, fingerprint, eye-off, check-seal, arrow-down, and check glyphs from `packages/design-system/src/components/Icon.tsx` on every build. The vector snapshot used by the build is saved in `shots/brand-icons.json`. Filled glyphs retain their repository geometry; they become faint outlines during the privacy beat. The font is `packages/web-wallet/public/fonts/Sen-VariableFont.ttf`. Palette and surfaces follow `packages/design-system/src/styles/styles.css`; the background and glass references are `components/Backgrounds.tsx`, `GlassCircle.tsx`, and `LiquidGlassPill.tsx` in that package. The wordmark is clean lowercase Sen.

## Rebuild

```sh
node tutorials/privacy-by-default/render.mjs --stills
node tutorials/privacy-by-default/render.mjs
```

`film.html` is a deterministic canvas timeline, with no interaction or toggle to activate privacy. `audio.mjs` generates a soft stereo pad, three restrained motion ticks, and one warm low note. The renderer uses the existing Playwright/ffmpeg kit and samples each frame at an explicit time. No external music or media assets are required.

The background drift has a 12-second period, so the closing atmosphere matches the opening. The full picture deliberately changes from the stationary end card back to the opening icons when repeated; the final URL remains fully visible for all of seconds 9–12. This is loop-friendly atmosphere, not an identical first/last full frame.

All text stays in the central safe region, with the URL at y=1170, away from common top and bottom social overlays. Review stills include the masking transition and the first and last frames of the end card. `shots/build.json` records the verified dimensions, duration, frame rate, and audio format.
