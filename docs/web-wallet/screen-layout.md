---
title: Wallet Screen Layout
---

# Wallet screen layout

## Type and spacing hierarchy

Use the design-system typography classes in `packages/design-system/src/styles/styles.css` on text elements. `GradientText` supplies the color treatment; its default size and weight are low-specificity CSS defaults so a type class can set the text role. Keep display balance and amount treatments as deliberate exceptions.

| Role | Class | Size / weight | Use |
| --- | --- | --- | --- |
| Page title | `zkm-type-page-title` | 20px / 700 | Routed panel heading |
| Sheet title | `zkm-type-sheet-title` | 24px / 700 | Modal or sheet heading |
| Section or empty title | `zkm-type-section`, `zkm-type-empty-title` | 18px / 600, 18px / 700 | Content heading or empty state |
| Card title | `zkm-type-card-title` | 16px / 600 | Option and summary row title |
| Body and field label | `zkm-type-body`, `zkm-type-body-med` | 14px / 400, 14px / 500 | Paragraph or form label |
| Dense body | `zkm-type-body-sm` | 13px / 400 | Compact detail or system text |
| Supporting text | `zkm-type-caption`, `zkm-type-caption-med` | 12px / 400, 12px / 500 | Card description or metadata |
| Badge | `zkm-type-badge` | 11px / 600 | Small status label |
| Input | `zkm-type-input` | 16px / 400 | Editable text, including on phones |
| Primary action | `zkm-primary-btn` with `zkm-type-button-primary` label | 56px high, 18px / 600 | Main flow action |
| Secondary action and chip | `zkm-type-button-secondary` | 14px / 600 | Panel action, secondary button, filter, inline chip |

The panel header keeps 48px above the title at widths above 640px and 24px below it. At 640px and below, the top padding is 24px. Horizontal padding is 40px, reduced to 16px on phones. Use 24px between major content blocks, 16px between related rows, 12px between form controls and empty-state elements, 8px between icons and text, and 4px between a card title and its description or a field label and input. Option rows use 12px padding. Standalone secondary actions and filter chips are at least 44px high; compact chips inside a field can be shorter. Let the parent flex or grid `gap` own spacing; avoid margins on the child text or action. Use the reusable `PanelActionButton` for small centered panel actions.

Routed wallet screens use the same page structure: `ww-main` contains the centered `ww-content`, which contains the top bar and one full-width `ww-panel`. The panel keeps its header above `PanelScrollArea`; optional controls can sit between the header and scroll area, and an action footer can sit below it. `PanelScrollArea` renders the surface, scroller, centered inner column, and desktop rail. Its `fixedHeader` slot holds controls above a bounded scroll region with a 16px gap, so scrolled content is clipped before reaching those controls. Screen components own their content and modals.

```text
ww-main
└─ ww-content
   ├─ ww-topbar
   └─ ww-panel
      ├─ header
      ├─ optional controls
      ├─ PanelScrollArea
      │  └─ ww-panel__inner → screen content
      └─ optional footer
```

Above 640px, `ww-main` has viewport height and does not scroll, the panel fills the remaining content height, and `ww-panel__scroll` owns vertical scrolling. The inner column is at most 480px wide through 1080px and 720px above it, shared with fixed controls and the chat footer through `--ww-panel-inner-max`. `ScrollArea` supplies the scroller, inner column, and one shared rail for panels, Home, and sheets. A passive scroll listener moves the thumb; `ResizeObserver` keeps its size current. The rail stays hidden until scrolling, then fades out after 900ms of inactivity. It remains visible while the thumb is dragged. Wheel events reach the scrolling surface, while its container handles thumb dragging.

At 640px and below, the page and card stay fixed, with the card 24px below the search row from the first render. Only `ww-panel__scroll` scrolls, using native wheel, touch, keyboard, focus, and programmatic scrolling. The card's title, Activity filter tabs, other fixed controls, and footers stay visible. The body clips 12px inside the card's bottom edge, above the bottom-navigation clearance. Short content creates no scroll range. Contacts retains its page-owned header and search, with the contact list scrolling below them. An expanded chat form can scroll inside its footer when the available height cannot fit its controls. `useMobilePanelViewport` only sizes the frame to the visible viewport, including keyboard changes; CSS bounds the body without synchronizing scroll offsets or moving the card. It releases the frame when the screen unmounts or the viewport crosses 640px. Mobile panels render no custom rail. The shell header and bottom navigation retain their existing styling; the phone tab bar provides `--ww-tabbar-clearance`, its height plus the 24px content gap, for the card's lower boundary.

Use `PanelScrollArea` from `packages/web-wallet/src/ui/PanelScrollArea.tsx` inside the panel. Pass `innerClassName` for content spacing or alignment and `scrollRef` when a screen needs to control its scroll position, as contact chat does. Keep overlays outside the scroll area. The panel header and footer remain siblings of the scroll area so they stay visible around the bounded body on desktop and phones.

Sheets use the same `ScrollArea` through `ModalCard`. The card’s vertical padding and fixed chrome frame `ww-modal__surface`, which contains the scroller, inner column, and rail. Scrolling and thumb travel stop at that surface’s top and bottom, keeping them clear of rounded corners. Sheet classes provide `--sheet-gap`, `--sheet-align`, and padding variables; the inner column owns content layout. `Modal` adds a native dialog around the card, while persistent onboarding frames compose `ModalCard` directly. The `chrome` slot keeps banners and controls outside the scrolling body. Scrollable sheet content must flow naturally inside `ww-modal__inner`: do not add a nested vertical `overflow: auto` container or height cap. Native fields such as textareas keep their own editing scroll. The sign-in account picker deliberately caps its option list at five rows and lets gestures pass to the sheet at the list edges. Content with its own scroll container, such as notifications and the scanner, opts out with `bodyScroll={false}`. Browser scroll checks must wheel or swipe over the content and drag the shared thumb through its full range; setting `scrollTop` alone does not detect a nested container swallowing gestures.

`Modal` supports `desktopSize="medium"` (800px maximum) and `desktopSize="wide"` (1080px maximum), both with 44px padding above 640px. The Earnings calculator, Contract addresses, and Endpoints dialogs use the medium size. At 640px and below, each retains its phone sheet layout.

## Home accounts

The page title is Home for Main Account and Savings Account for Savings. Both use the same routed panel, responsive inner column, and scrolling structure as other wallet pages. Draft onboarding, activation, and the account screen share `HomePage`. The saved identity's pending marker holds the activation view until registration detection settles it; bridge progress alone never reveals the account screen underneath. The account view mounts only after that handoff, including its balance, actions, activity, and sheets.

When a Savings deployment is available, `AccountSwitcher` replaces the Balance label with an account pill beside the visibility toggle. Its dropdown shows Main Account and Savings, both balances, the current Savings APY, and their total; figures respect the hidden-balance preference. Selecting an account closes the menu and returns focus to the pill. The selected account owns the single balance display, its APY and earnings when applicable, actions, and activity. Savings places its APY pill after the full balance as a bottom-aligned sibling with the amount’s excess font descent trimmed, wrapping the pill to the next line when space is tight; earnings stay below. Main Account’s Send and Receive actions both open Payments. Its panel carries the current account's accessible name.

The account is encoded in Home's query (`/` for Main, `/?account=savings` for Savings), preserving keyboard focus, direct links, and browser history on one mounted page. Existing `/savings` links redirect to the Savings account on Home. Savings follows Home in the sidebar and phone menu and is selected for the Savings account. Phone quick navigation keeps Home selected for either account. Savings has three action tiles: Add to Savings, Move to Main Account, and Calculate. Calculate opens the shared earnings calculator sheet. Once Savings history has loaded, an empty feed shows an informational placeholder and Add to Savings receives a brand-gradient hairline; any transaction removes that emphasis. The empty state has no action button.

## Home activity preview

Home and Activity read the same entries from `useActivityEntries`. Activity uses split rows with a trailing action menu or completion check; Home uses compact rows grouped under Incoming requests and Recent activity. Home shows up to two incoming requests from approved contacts and three other recent entries; the Recent activity heading links to the full feed. Every clickable compact row uses one detail target; an incoming request declines or pays from its detail. The row component owns avatar construction and sizing, name, amount, status, and action anatomy; each Home section owns only its heading and grouped surface. The feed creates the same row nodes for Home and Activity; the surrounding `ActivityRowVariantContext` supplies `compact` on Home and `split` on Activity, with an explicit row variant taking precedence. Compact incoming requests format unsigned amounts from their numeric value.

## Activity filters

Activity has All, Deposits, Withdrawals, Sent, and Received categories. Sent and Received contain contact payments and links; bridge deposits and withdrawals have their own categories. Savings moves count as a deposit or withdrawal from the displayed account’s perspective. Unpaid requests and tag purchases remain in All. The Options button sits opposite the first date heading and remains on the right in empty filtered views. Its menu contains Show pending only (Show all when active), then Export CSV below a divider. Pending-only intersects the selected category and persists when categories change. Options and Add contact in Contacts share `PanelActionButton` styling. Menus reuse the design-system `ActionMenu` for placement, keyboard navigation, dismissal, and focus handback. A shortcut to requests from others appears in All with pending-only enabled and opens Incoming requests. On narrow screens the category strip scrolls horizontally.

## Payments

Payments at `/payments` starts with Incoming requests and a pending count when incoming requests are available. One shared dashed box summarizes empty directions: “You have no active requests.” when both counts are zero, “You have not requested any payments.” when only outgoing is empty, and “No one has requested payments from you.” when only incoming is empty. The box disappears when both counts are positive. Loading and unavailable reads have their own status, so an unread inbox never appears empty. The count includes pending, unexpired, unanswered requests from approved contacts and, when enabled in Settings, others. `/payments/requests` groups them under Contacts and Others using the contact-list section styling, omitting empty groups. Clicking a row opens the shared request detail with Send and Decline; requests from others retain their identity warning. Old `/requests/non-contacts` links redirect here. Home includes only requests from approved contacts.

Payments also shows Outgoing requests with a combined count of unpaid contact requests and request links. Its summary shares the single dashed status box with Incoming requests. `/payments/requests/outgoing` groups these under Contacts and Links, excluding expired, cancelled, declined, fulfilled, funded, and unlisted generic-code requests. Contact requests reuse the detail and cancel sheets; links reuse share and remove sheets. Both directions reuse Activity’s grouped surfaces, separators, and split rows with less padding. Clicking a row opens its detail; Decline, Cancel, and Remove sit in the vertical three-dot menu. They share the panel, section, summary, row, and empty-state components in `RequestList`, and the live request subscription and expiry clock in `useRequestRecords`.

Request summaries use compact rows with muted icons, titles, and count badges; the primary methods keep larger brand-gradient icons. A Payment methods divider appears before the primary methods only when at least one request count is positive. Below the request summaries, Payments lists Send via Paylink, Request via link/code, and Pay/Request directly. The direct action opens Contacts, where selecting a contact opens their chat with Send and Request actions. At 640px and below, Contacts hides Add contact and uses the Search @tag to add contacts placeholder in its search field. Desktop and phone navigation share a single Payments item, which stays active for link sheets, contacts, and QR codes. Legacy `/send` and `/requests` routes redirect to Payments. Send via Paylink opens the funded-link sheet at `/links/new`, retaining its first-use explanation. A shared route keeps Payments mounted behind the sheet and starts the sponsored-rail check on the page. An unknown result holds Create paylink disabled while the form stays open; a nameless account or a known pending registration still shows the registration requirement on the attempt.

Request via link opens `/requests/new` as a sheet over Payments using the paylink sheet’s chrome and fields. Amount and note are optional; Generate link creates the request, then the same sheet shows Share link, an “Or use QR code below” divider, and the QR code. The code step uses `PayModalChrome` emphasis to display a specified amount in the shared bold title style and the request label as a muted caption; Any amount stays a caption, and the note sits directly below the amount in the same header group with its body style. Back returns to the details step; Close returns to Payments. Each generated request takes its own address and preserves earlier links. The menu’s QR icon opens `/receive` directly on a generic, any-amount QR code inside the screen card with Save and Print. Its Back, Close, and Escape actions return to Payments. Generic codes and generated requests use separate cache keys; paid-state handling and code rotation stay with each flow.

## Withdrawal entry

The withdrawal picker renders immediately while sponsored-rail eligibility is checked. Its entry sheets stay mounted during that check, with transaction confirmation disabled until it clears. A confirmed unavailable rail still shows the registration requirement when a withdrawal is attempted. The existing-address method needs no deployment lookup; optional methods use the resolved deployment cache when available, and a cold lookup adds only methods the deployment supports.
