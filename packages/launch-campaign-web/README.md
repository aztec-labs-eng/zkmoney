# @obsidion/launch-campaign-web

zk.money waitlist campaign front end (ULT-560 + sub-issues ULT-562..566): landing page, post-signup
tag-share screen, and the queue-actions hub with its notifications, verify, share, and invite flows.
React + Vite, built on `@obsidion/web-ds` (consumed from source via a Vite alias, like web-wallet).

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm preview    # Serve dist/
pnpm typecheck  # tsc --noEmit
```

Deploys to Vercel with zero config (framework auto-detected as Vite, output dir `dist/`).

## Front end only, mock data

There is no backend. Every dynamic value comes from `src/mocks/`, whose exported types
(`WaitlistApi` etc.) are the contract a backend has to fulfil; real definitions land in ULT-453.
`src/copy.ts` holds the spec's strings verbatim so campaign copy can be diffed against the tickets
without reading components. Screens subscribe to the mock's channels, so the 24h join counter and
queue position visibly tick.

### Reaching every state

A **states** button (bottom-right, dev builds or `?dev=1`) links to every screen/row state and can
force the next lookup/sign outcome. The same states are reachable directly:

- URL params: `?screen=landing|verified|queue|in`, `?handle=<x>`, `?zk=verified`, `?aztec=verified`,
  `?share=completed`, `?joined=<n>`, `?notif=auto|seen`
- Address-suffix rules (paste any address in a verify flow): last hex char `0/1` role not found,
  `2/3` two roles found, `c/d` signature failure, `e/f` already claimed, anything else one role +
  successful sign

## Integration notes

- **Notifications prompt persistence** is `localStorage` (`lc.notifPromptSeen`). Needs a
  server-side flag on the user record, or the modal reappears on a new device / after a cache clear
  (flagged in ULT-560).
- **X OAuth is stubbed**: the landing CTA resolves the mock user directly. The real flow is a native
  X OAuth redirect plus a server callback returning the handle.
- **The share card rides along as a link preview, not an upload.** X's web intent cannot attach
  media, so `invite.zk.money` must serve the card render as its OG image. The compose URL carries
  the exact draft copy plus the user's referral link.
- **Per-platform share behavior** (ULT-566 out of scope): X/Telegram/WhatsApp/Reddit open their web
  share endpoints with the invite message; Signal and Discord have no web share endpoint, so those
  copy the link. Revisit at integration.
- **"✓ Copied!" reverts after 2s**; exact timing isn't in the frames (flagged in ULT-566).
- **Already-claimed on the connect-wallet path** has no designed post-dismissal state (gap flagged
  in ULT-563/564); it returns to the entry screen.
- **Privacy strings await sign-off** (ULT-461); they live in `src/copy.ts` and swap without touching
  layout. The two signature-helper variants are intentionally different; do not unify them.
- **Loading/error states are undesigned**; minimal defaults are used.

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate.
