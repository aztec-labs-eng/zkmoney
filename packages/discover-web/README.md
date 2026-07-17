# @obsidion/discover-web

The public **Discover zk.money** site — a cinematic, scroll-driven, partly-3D journey through private, self-custodied, person-to-person payments on Aztec. Target production URL: **https://discover.zk.money**.

Lives at `packages/discover-web` in the root pnpm workspace (registered in `pnpm-workspace.yaml`). It is an independently deployable static Vite site: no backend, no API keys, no analytics, no third-party requests.

## Commands

```shell
pnpm i --filter @obsidion/discover-web   # from repo root, once
cd packages/discover-web
pnpm dev            # dev server on http://localhost:5175
pnpm build          # production build → dist/ (index.html + 404.html)
pnpm preview        # serve dist/ on http://localhost:4175
pnpm typecheck      # tsc --noEmit (strict)
pnpm test           # Vitest unit tests (engine math, timeline, content, modes)
pnpm test:e2e:install  # one-time: playwright install chromium webkit
pnpm test:e2e       # Playwright e2e (builds + serves automatically; 4 viewport projects)
node e2e/shoot.mjs <outdir> [w] [h]   # visual-inspection harness: 3 frames per chapter
```

## Deployment (Vercel)

Deploy this package as its own Vercel project, exactly like `paylink-web` / `auth-web`:

1. Create a Vercel project with **Root Directory** = `packages/discover-web`. Build command `pnpm build`, output `dist`. `vercel.json` in this package adds security headers (no-referrer, nosniff, DENY, permissions-policy).
2. Attach the domain `discover.zk.money`.
3. Add the DNS record in `iac/dns/records.tf` — a `discover` CNAME to `cname.vercel-dns.com.` in the `zk.money` Route53 zone (mirroring the existing `paylink` / `auth` records), then apply the IaC.
4. Unknown paths serve the built `404.html` automatically (no SPA rewrite is configured, deliberately).

The site is fully static; `dist/` is self-contained (fonts included, zero external requests). three.js ships as a lazy chunk (~131 KB gzip) that streams in after first paint.

## Architecture

```
src/
  content/    Typed source of truth: chapters + copy (chapters.ts), site modes/CTAs/
              features (site.ts), claim-by-claim audit trail (claims.ts), types.ts
  engine/     Deterministic scroll system: pure timeline math (timeline.ts), the
              rAF scroll engine (ScrollEngine.ts), progress-driven copy (Reveal.tsx)
  canvas/     Shared pose system (poses.ts — where the note is, per chapter, per
              progress) + the 2D diagram layer: exposure graph, proof lattice,
              chat bubbles, gate, strata, avatars, labels (scenes.ts, draw.ts,
              Stage.tsx). Doubles as the full-frame renderer when WebGL is absent.
  three/      The 3D layer: the note as a faceted crystal gem (gem.ts — exploding
              facets, interior points, fresnel shell, gradient edges), depth
              starfield + nebula backdrop + pointer parallax (ThreeStage.tsx),
              procedural sprites (sprites.ts)
  components/ DOM layer: ChapterSection (semantic + pinned copy), ChapterNav rail,
              Header, Finale (CTAs + feature index + footer), DetailDisclosure
e2e/          Playwright suites: journey (forward/backward/reversals/fast/inertial/
              refresh), navigation (deep links, history, 404, meta), modes
              (reduced motion, WebGL fallback, keyboard, launch modes, privacy),
              determinism (pixel-identity from both scroll directions)
```

### The deterministic scene system

Every visual state derives from the scroll position — never from one-shot triggers:

- Chapters are tall sections (`length` in viewport-heights, from `chapters.ts`); a `position: sticky` child pins each scene while its choreography plays.
- `ScrollEngine` measures the real section offsets and maps `scrollY → {chapter index, local progress 0..1}` on a rAF loop. The mapping (`engine/timeline.ts`) is pure, monotonic, and unit-tested for boundary exactness.
- **One pose system, three consumers.** `canvas/poses.ts` computes the note's screen-space pose (position, radius, open, flatten, hue, alpha) per chapter per progress. The 3D gem, the 2D overlay labels, and the 2D fallback all read the same numbers, so every layer agrees in both scroll directions.
- The 2D scenes draw the diagram layer; the 3D stage draws the note, a second mini-note (deposits, withdrawals, constellation flights), starfield, and nebula. Gem rotation is scroll-driven (`0.3 + global × 0.42`), so backward scrolling literally spins it back.
- Boundary contract: every scene begins and ends with only the sealed note at the view's focus point, except neighbors that intentionally share a renderer (the exposure graph is *built* by scene 1 and *dissolved* by scene 2 through the same function). Adjacent scenes agree exactly at the boundary scroll position.
- Copy uses `<Reveal>`: opacity/transform are pure functions of chapter-local progress. Transient interaction state (the "For the curious" panels) is reconciled on chapter exit.
- Procedural visuals use a seeded RNG — identical on every visit and in both directions. Ambient time only breathes (<2% scale, slow precession) and is pinned by `?freeze=1` (the pixel-determinism tests) and by `prefers-reduced-motion`.
- Adaptive quality: sustained slow frames drop the pixel ratio once (both canvases).

### Rendering fallback chain

1. **WebGL (three.js)** — the intended experience for ~everyone: 3D gem + atmosphere under a transparent 2D diagram canvas.
2. **2D canvas** — if WebGL is unavailable, its context dies, or the three chunk fails to load (error boundary), the 2D layer draws the backdrop, dust, and the note itself. Same choreography, same poses.
3. **No canvas at all** — the copy is normal DOM and remains fully readable; `<noscript>` carries the core message.

`prefers-reduced-motion` does not swap experiences: scrolling drives all choreography (user-controlled motion), and the ambient idle motion + pointer parallax are disabled.

## Chapters, copy, and claims

- All copy lives in `src/content/chapters.ts` — headings, paragraphs, late-revealed "beats", the optional "For the curious" technical layer, a screen-reader scene description, and the scroll length. Editing copy never touches animation code.
- The finale feature index lives in `site.ts` (`FEATURES`) with per-feature status and an anchor back into the journey.
- **`src/content/claims.ts` is the audit trail**: every load-bearing public claim with its implementation-backed source, plus explicitly flagged `needs-human-review` items. `content.test.ts` enforces a forbidden-vocabulary list (no "anonymous", "untraceable", "mainnet", "App Store", token names, etc.) over all copy.

## Launch modes

`SiteMode = "prelaunch" | "invite" | "live"` (default **prelaunch** — the repo-verified state: private beta on Aztec testnet).

- Build-time: set `VITE_SITE_MODE=invite|live`. Preview/tests: append `?mode=invite|live`.
- Each mode controls the availability sentence and both CTAs (`MODE_CONTENT` in `site.ts`). `showCampaignMotif` exists per mode but is `false` everywhere — no campaign material exists in the repo (guarded by a unit test).

**Before flipping to `invite` or `live`** (see `claims.ts`): replace the primary CTA link (currently the verified X account — no App Store / TestFlight / waitlist URL exists in the repo), and re-review the availability copy.

## Verification status & human-review list

- Unit tests: 26 (timeline math, easing monotonicity, seeded determinism, content/claims/mode invariants).
- Playwright: 82 tests × 4 viewport projects (1440×900, 1024×768 Chromium; iPhone 12 390×844, 360×740 WebKit) — forward/backward walks with per-chapter visibility assertions, boundary-oscillation stability, fast jumps, wheel + inertial-style scrolling, refresh-mid-journey, deep links, history back, feature-card anchors, 404, metadata, reduced-motion, WebGL-failure fallback, keyboard flow, launch modes, a zero-third-party-requests guard, and a **pixel-identity proof** that chapter midpoints render identical frames from either scroll direction.
- Visually inspected at all four viewports, three frames per chapter, plus an external design-review pass whose findings (composition, label hygiene, choreography order) were applied.

Needs human review before/at launch (also in `claims.ts`):

1. invite/live primary CTA destinations (no real distribution links exist yet).
2. "Guess Who's Back?" campaign motif — not in the repo; flag stays off.
3. Public token naming ("one supported stablecoin at launch" is the current wording).
4. Deposit-fee phrasing (site says "a small flat fee", deliberately no dollar figure).
5. DNS record + Vercel project for discover.zk.money (nothing exists in IaC yet).
