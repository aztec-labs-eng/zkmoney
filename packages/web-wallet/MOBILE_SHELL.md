# Phone shell

At viewport widths up to 640px, Home uses a compact account, notification, search-toggle and menu row. Opening search focuses the existing `TagSearchBar` beneath that row. Escape closes it and returns focus to its toggle. Search lookup, contact verification and navigation use the existing contacts implementation.

This is an inferred composition of the [identity/bell/menu Home](https://www.figma.com/design/zs3tOmdrtUhPbpkREm4Mky?node-id=10231-69211) and [search-field Home](https://www.figma.com/design/zs3tOmdrtUhPbpkREm4Mky?node-id=10212-61660) references. The [Menu reference](https://www.figma.com/design/zs3tOmdrtUhPbpkREm4Mky?node-id=10212-62914) retains primary navigation. The Home and Menu reference screenshots are 402×879; their measured wallet content region is 402×678 (Home begins at y=123; Menu at y=124). Browser controls are outside the app. Runtime sizing never subtracts their height. Design review of this composition remains pending.

## Page interfaces

`usePhoneLayout()` matches the ordinary 640px CSS media queries. `SidebarLayout` accepts `mobilePageHeaderPaths?: readonly string[]`, defaulting to an empty list so every route retains shell navigation. ULT-783 opts in with `<SidebarLayout mobilePageHeaderPaths={["/contacts"]} />` when its Contacts back/title row and search field are present. Matching uses the exact pathname; contact detail routes retain the shell header. Desktop retains the global top bar. `useShellActions()` exposes `openMenu()` and `openShareTag()` to page-owned controls. Scan controls remain absent until the scanner is implemented.

Opting into a page header also unmounts the shell notification bell and its transient toast queue on that phone route. Persisted notifications remain available through the bell on other routes. The Contacts page owns its back/title and search controls; its final notification access and Share origin/focus behavior are coordinated with ULT-783 and ULT-785.

`TagSearchBar` accepts optional `autoFocus` and `onDismiss` props; `onDismiss` handles Escape. The phone shell mounts one search field while expanded. Keyboard focus moving to another element outside the field and results dismisses the results. A blur with no focus target keeps results mounted so Safari can deliver a result tap; outside pointer interactions still dismiss them. Search results retain their existing lookup and save state.

The phone `.ww-main` and `.ww-content` have a minimum height of `100dvh` and grow with their content. `.ww-content` is a column flex container; `.ww-shell-header` has its intrinsic height and does not shrink. Routed pages are direct flex children and can use `flex: 1` for remaining space. There is no header-height subtraction. The outer content owns the top, left, right and bottom safe-area tokens once. Flow-specific panels must preserve that sizing and choose their own internal scroll ownership.

## Overlays and navigation

The phone menu uses a native modal dialog. The browser contains focus and makes the page behind it inert. Opening the menu focuses Close menu, closes search and notifications, and locks document scrolling. Escape, Close menu, backdrop activation, route changes and crossing the phone breakpoint release it. Dismissal preserves focus requested by the destination page, otherwise restoring the opener when it is still visible; a resize to desktop falls back to the active navigation item. The fixed menu applies all four safe-area tokens and scrolls to Settings and Logout on short viewports.

Share and Logout close the menu before mounting their existing modal. Phone identity, notifications and search use the same unlock condition as the guarded page. Locking clears expanded phone search. Closing notifications through the shell marks them read. Primary destinations remain available through the menu. Desktop navigation stays visible. Between 641px and 960px, a narrower sidebar and wrapping top bar keep Home and search usable.

Home retains its balance source, four payment actions, incoming requests, transaction and Pending tabs, View all route, and registration/recovery notices. Phone Home omits the desktop promotional rail: Invite friends, iOS app release, the duplicate paylink card and the duplicate Share card. The real claim reminder renders below the wallet, with its Open and Dismiss actions intact. Registration, secure-name and recovery notices remain before Home; incoming requests keep their existing order. Paylink creation remains available through Send and identity sharing through menu Share @tag. Long content scrolls with the page. Desktop rail content is unchanged.

## Verification inputs

Run `pnpm ui:capture --plan scripts/ui-capture/plans/shell.json --preset all` and `pnpm ui:capture --plan scripts/ui-capture/plans/home-empty.json --preset all`. The `empty` scenario has a known zero balance and no feed entries; `fresh` retains its funded balance for other flows. `shell.json` covers populated Home, the transaction widget, Pending, notifications, expanded search, menu scrolling and View all. Every screenshot checks horizontal overflow, including the open notification panel. The phone panel and toast both span the header width inside its safe-area padding. The existing `drawer.json` remains usable. Use `--safe-area 20,12,34,12`, both browser color preferences, a 402×678 reference comparison, breakpoint widths 639/640/641 and desktop 1280×832 as additional checks.

The product remains dark under light and dark browser preferences. Headless captures establish rendering, navigation and automated focus checks. Physical iOS Safari and Android Chrome keyboard, toolbar and safe-area behavior, along with design approval, remain separate acceptance checks.

Stable control names are `Open search`, `Close search`, `Search @tag`, `Open menu`, `Close menu`, `Wallet menu` (dialog), `Primary navigation` (navigation), `Notifications`, and `Share @tag`. The account button includes its visible identity in its name: `Account settings, @handle.zk.money`.

## Web Figma phone fidelity

Phone Home and menu payment actions follow Deposit, Receive, Send, Withdraw. Desktop keeps its existing order. The phone menu uses the web Menu frame's 40px horizontal insets, top separator, 24px group spacing, 52px rows and 24px glyphs. The shared phone header keeps the combined identity, Notifications, expandable Search and Menu interaction; its identity pill uses the web reference border and spacing. This combined composition still requires design review.

`PhoneIcon` from `src/ui/PhoneIcon.tsx` is opt-in. Its props are `name: PhoneIconName`, `size?: number` (default 24), `color?: string` (default currentColor) and `className?: string`. It renders a decorative CSS mask from the original monochrome web Figma SVG; the calling control owns its accessible name. Names are `home`, `person`, `coins`, `arrow-down`, `send`, `tray-withdraw`, `history-clock`, `settings`, `logout`, `qr-code`, `x`, `search`, `menu`, `arrow-left`, `search-field`, `scan`, `chevron-right`, `copy`, `share-forward`, `bell`, `eye` and `flashlight`. Asset hashes and web Figma node IDs are in `src/assets/phone/provenance.json`. Design-system Icon, TopNavIconButton and shared Modal defaults are unchanged. Contacts, Share and Scanner opt in in their owning layers.

Only exact phone Home receives `.ww-shell--home`. Its gradient preserves the existing web SVG's intrinsic dimensions and uses the web Figma circle position; other route backgrounds are unaffected. Its content uses 24px side insets, 50px balance text, 32px action glyphs and the original web deposit illustration layers. The layout grows with notices and long content rather than subtracting a fixed header height.
