# zk.money design system: how to build with it

**Dark by default.** Every surface sits on the dark canvas; `<html data-theme="light">` switches the color tokens to the light theme. Wrap each screen you build in `<ZkMoneyRoot>` (use `flush` to remove its 16px padding). It applies the `#181818` background, `--text-primary` color, and the Sen body font; components are illegible on white without it. Phone-width layouts are the native shape: constrain screens to 360 to 400px.

**Styling idiom: CSS custom properties + component props.** Components carry their own styling; you style layout glue with the tokens below (inline `style` or small style blocks). There is no utility-class system; the only classes you may reuse are the type helpers listed here. Never hardcode hex values that a token covers, so every theme reaches the component.

- Surfaces: `--surface-canvas` (#181818 app bg), `--surface-dark` (#070707 deep base), `--surface-sheet` (#212121 bottom sheets), `--surface-card` (white 5%, cards/rows), `--surface-faint` (white 3%), `--surface-strong` (white 20%), `--surface-pink` (destructive fill)
- Text: `--text-primary` (#FDFDFD), `--text-secondary` (#BFC2D7), `--text-muted` (finished and upcoming steps, captions), `--text-tab-inactive`
- Ink: translucent text, lines and fills use `rgba(var(--ink-rgb), alpha)`, white in dark and navy in light. A fill that keeps its color in every theme (a brand gradient, a toast) takes the `zkm-on-brand` class, which keeps its contents white
- Accents: `--accent-green` (success/credit), `--accent-gold` (awaiting/request), `--accent-pink` (destructive/error), `--accent-orange` (in progress), `--accent-amber`, `--accent-bluegrey`
- Brand: `--purple-500` (#A000FF), `--blue-500` (#0099FF), `--purple-400` and `--blue-400` (links, bullets and focus rings; darker in light, so a fill that keeps its color pins the dark one, as with `--on-brand-blue-400`), `--gradient-brand` (purple to cyan), `--gradient-title` (white to gray, for hero/title text), `--gradient-bg` (purple glow canvas)
- Shape and rhythm: `--radius-4/-8/-12/-16/-32/-full`; `--space-2/-4/-8/-12/-16/-20/-24/-32/-40/-80`; hairline borders use `--border-hairline`, shell cards `--border-card`; type sizes `--font-size-*`
- Layout: `--shell-nav-width`, `--shell-topbar-height`, `--shell-content-width`; breakpoints `--breakpoint-phone` (640), `--breakpoint-compact` (960), `--breakpoint-wide` (1180), mirrored by `BREAKPOINTS` and `atOrBelow()` in TypeScript. A media query cannot read a custom property, so write the pixel value and name the token beside it
- Fonts: Sen for all text. `--font-display` (titles, buttons, amounts) and `--font-body` (body, captions, data) share the Sen family and differ only in role
- Type helper classes: `zkm-type-hero` (50px amounts), `zkm-type-display` (32), `zkm-type-title-md` (24), `zkm-type-title-sm` (20), `zkm-type-section` (18), `zkm-type-card-title` (16), `zkm-type-body` (14), `zkm-type-body-sm` (13), `zkm-type-caption` (12), `zkm-type-micro` (11)

**Money and identity conventions.** Amounts are strings; a leading `+` renders green in rows. Handles are `@name` (subtitle "zk.money"); L1 wallets show a truncated `0x…` address. Avatars derive their gradient deterministically from the handle: pass the same `name` everywhere and colors stay consistent. Icons: use `<Icon name="…"/>` with canonical names (`send`, `receive`, `clock`, `history-clock`, `payments-arrows`, `home`, `person`, `scan`, `bank`, `link`, `qr-code`, `share`, `tray-deposit`, `tray-withdraw`, `check-circle`, `alert-circle`, `x`); SF Symbol names from iOS specs (e.g. `clock.fill`) also resolve.

**Read before styling:** `styles.css` (tokens at top), each component's `.prompt.md` (usage) and `.d.ts` (API).

**Idiomatic screen skeleton:**

```jsx
<ZkMoneyRoot flush style={{ width: 390, minHeight: 700, display: "flex", flexDirection: "column" }}>
  <TopNavBar title="Activity" trailing={<TopNavIconButton icon="filter" />} />
  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "var(--space-8)", padding: "0 var(--space-16)" }}>
    <ActivityListRow counterparty="@cyphergirl" timestamp="Today, 11:15" amount="+$25.23" />
    <ActivityListRow counterparty="Payment link" avatarIcon="link" timestamp="12 Jul" amount="-$50.00" statusLabel="Unclaimed" />
  </div>
  <TabBarShell tabs={[{ name: "home", label: "Home", icon: "home" }, { name: "activity", label: "Activity", icon: "history-clock" }]} activeTab="activity" />
</ZkMoneyRoot>
```

One `PrimaryGradientButton` per screen; secondary actions use `buttonStyle="dark"`. Confirmation flows compose `ConfirmationSheetShell` on `--surface-sheet`; destructive confirms pair `DestructiveActionButton` with a dark "Keep waiting" button.
