# @obsidion/launch-campaign-web

Desktop landing page for the zk.money launch campaign — the waitlist "Verify" screen: hero pitch,
the three queue-jumping steps, and the "Join waitlist with X" CTA.

```shell
pnpm dev         # http://localhost:5174
pnpm build       # static bundle -> dist/
pnpm test        # vitest
pnpm typecheck
```

## Design system

All colour, radius, spacing and type values come from `@obsidion/web-ds`; `src/index.css` only holds
the campaign-specific layout. `vite.config.ts` and `tsconfig.json` resolve `@obsidion/web-ds` to the
package's TypeScript source (the same redirection `design-system/.storybook/main.ts` uses), so no
design-system build step is needed. Sen is loaded from the design system's bundled variable TTF.

The one value with no design-system token is the monospace face used by the eyebrow, countdown pill
and signup counter (`--lc-font-mono`, a system mono stack). Promote it to a design-system token if
another surface needs it.

## Configuration

| Env              | Default                | Purpose                                      |
| ---------------- | ---------------------- | -------------------------------------------- |
| `VITE_LAUNCH_AT` | `2026-08-11T00:00:00Z` | Date the header countdown pill counts toward |

## Not wired up yet

The screen is presentational. The X verification CTA (`VerifyScreen`'s `onJoin`) has no handler and
the signup total is the placeholder constant in `src/config.ts` — there is no waitlist service to
read either from yet.
