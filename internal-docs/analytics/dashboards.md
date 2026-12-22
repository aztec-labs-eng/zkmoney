# Web-wallet usage metrics — dashboards and views

The existing project and all pre-release events belong to staging; production uses a separate project.

The reporting layer for the wallet-first usage metrics (ULT-733, closing the ULT-719 gaps). Every
measurable outcome in ULT-719 maps to a named PostHog dashboard panel or a gated Postgres view. The
data flows: the wallet emits allowlisted events to zkmoney-api, zkmoney-api dual-writes to PostHog
server-side, and the paylink stream reaches PostHog only as the 24h-delayed degraded copy — the k=5
Postgres views remain the precision path.

## Two read paths

| Path               | Data                                                                                                                                      | Access                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| PostHog dashboards | `/events` passthrough (near-realtime; campaign passkey pings hourly) + degraded paylink copy (~24h delay, day-truncated, HMAC'd link ids) | PostHog project members       |
| Postgres k=5 views | `paylink_events` weekly aggregates, k=5 floor                                                                                             | `zkmoney_reporting` role only |

PostHog event names: `/events` rows arrive under their wallet event name (`distinct_id` = the
wallet's persistent anonymous device id). Cohort caveat: on 2026-08-28 (ULT-740) the device id
became a derivation of a local base id and every existing device's id rotated once — devices first
seen before that date reappear as new devices, so retention curves spanning the cutover undercount.
Degraded paylink rows arrive as `paylink_funnel` with a `stage` property (`created` / `link_opened`
/ `claimed` / `refunded`) and `distinct_id` = the peppered link id — deliberately a different id
space, never joinable to a device.

## What consent lets the dashboards see

The wallet's analytics have two streams.

- **Onboarding**, from a new visitor's first page (a payment link, a request link, a pay page, the signup or the login screen) to the confirmed tag or the login, is always on. Its events carry no identifier: no session id, no viewport, no cookie, no user agent. The API stores them at the UTC hour and the hourly job sends them under `distinct_id: "anonymous"`, so they count signups, not people. The [daily wallet count](#daily-wallets-every-browser) rides the same stream, whatever the consent answer.
- **Usage**, everything after onboarding, and paylink lifecycle events leave the device only from a browser whose `analyticsConsent` is on. It is off by default. The wallet asks once, when onboarding ends: the identity holds a confirmed tag, or the wallet has no tag. Settings keeps the toggle. Events from before an answer are dropped, not buffered, and are never sent later.

The marketing page pings, the docs site pings, the campaign pings and the hand-off diagnostics also report without consent, with no identifier.

So every device panel counts consenting browsers, and a missing usage step is not drop-off unless the same browser had consented before that step. The daily wallet count is the one count that covers every browser. In particular:

- A first boot is invisible: `pxe_boot_completed` for a new wallet fires before its consent answer, so its first recorded session starts at a later boot.
- A visitor without an account is never asked. Their link open, route choice and cash-out to Ethereum report only if the browser consented earlier (for example, it holds or held another wallet). A pending cash-out report is kept with the browser's active account data, so one that signs up or in before the burn mines is not reported.
- A golden-ticket signup claims its link during signup, so that claim is not sent.
- A returning user who signs in on a new browser is asked once their identity holds no pending tag.

Consented wallet events, from the web wallet and the mobile app, also carry the device's approximate country and first-level region (see [Wallet geography](#8-wallet-geography)). No other stream carries them, whatever its consent answer.

Nothing here can be recovered by replaying earlier behavior after consent, and the wallet does not try.

## Daily wallets (every browser)

`wallet_opened` counts the browsers that opened a wallet holding an account on a UTC day, whatever their consent answer. No panel reads it yet.

When it fires. Once per account session, as soon as the account opens, without waiting for the first balance. A link's visitor, a wallet with no account, a locked wallet whose account never opens, and demo mode send nothing. The wallet keeps one device key on its wallet database, the UTC date it last sent the ping, and saves the day before it sends, so a browser sends at most one a day.

What it carries. Only its name, the platform and the build version, on the onboarding stream's footing: no session id, no cookie, no viewport, no user agent and no props. The API stores it at the UTC hour with the build version, which stays in Postgres apart from the app's listed release (below), and adds no geography. The hourly job sends it from the API under `distinct_id: "anonymous"`, with GeoIP off and no person profile, so PostHog never sees the browser's IP address and adds no location.

Which front sent it. The web wallet sends `platform: "web-signup"`. The mobile app's wallet page sends the same ping with `platform: "ios"` or `"android"` and its semver build version, through the same `/svc/usage` path, so filtering `platform` compares daily wallets on web and mobile. An app install counts like a browser. The app's ping also reaches PostHog with its release as `app_version`, such as `0.0.1`, since the export pattern (`FORWARDED_APP_VERSION` in `packages/backend/zkmoney-api/src/routes/events.ts`) accepts any semver release; its build number stays in Postgres, and so does the web's build version.

How to count it. A day's count is `SELECT toDate(timestamp) AS day, count(DISTINCT uuid) FROM events WHERE event = 'wallet_opened' GROUP BY day`. Count distinct `uuid`, not events, because the hourly send can repeat an hour. Unique users mean nothing here: every row has the same distinct id.

Caveats:

- It counts browsers, not people. One person on a phone and a laptop counts twice, and two accounts in one browser count once.
- A browser that clears its site data, or a private window, starts over and can count twice in a day. A browser whose wallet database cannot keep the day across page loads, such as one without OPFS whose database lives in memory, or cannot save it at all, sends once per page load.
- It cannot be joined to any other event. It holds no identifier, so it says nothing about what those browsers did.
- A tab kept open across midnight UTC counts only for the day it loaded, until it reloads.
- The day is the browser's own UTC date, and the timestamp is the hour the API received it, so a browser with a wrong clock can land a ping on another day.
- Builds before this event send nothing, so counts start with the release that ships it.

## Savings moves

`savings_move_completed` counts the moves into and out of Savings that landed, one event per move. No panel reads it yet.

When it fires. Once, from the device that made the move, in the session that sees it claimed. A failed, recovered or dropped move, a swap between vaults and a move rebuilt from its burn on chain, such as another device's, send nothing. A move claimed before that session began is never sent, whether or not an earlier session sent it, and neither is one claimed while consent is off.

What it carries. It rides the usage stream, so only a consenting device sends it. Its `direction` is `in` or `out`, and its `vault` is `sky` for Sky's savings, whatever its feature id in the deployment, or the vault's holding id, such as `steakhouse-usdc`. It carries no amount: the chain already gives the counts and the volume. A holding id the API's `FORWARDED_PROPS` does not list reaches PostHog without its `vault`.

## 2026 Wrapped

The 2026 Wrapped pill on Accounts and the video it opens (`packages/web-wallet/src/ui/wrapped`) send six events. The pill shows only once the video is hosted, so nothing arrives before then. The [2026 Wrapped dashboard](#12-2026-wrapped) reads them.

| Event | Props | Fires |
| --- | --- | --- |
| `wrapped_shown` | none | The pill's first showing in a page load |
| `wrapped_opened` | none | Watch video, or a press anywhere on the pill but Dismiss |
| `wrapped_watched` | `depth`: `25`, `50`, `75` or `100` | The first time playback passes each percent of the video in one opening of the player, and every depth not yet sent at its end. Never while the player rests on its 2026 frame, and not again on Watch again |
| `wrapped_shared` | none | Share on X |
| `wrapped_dismissed` | none | Dismiss on the pill |
| `wrapped_failed` | `attempt`: `1` or `2+` | A failed video load: `1` for the opening's first load, `2+` for a load after Try again |

What they carry. They ride the usage stream, so only a consenting device sends them, with `viewport` (`lg` is the desktop top bar's pill, `sm` the phone's row) and the API's geography. They carry no URL: Share on X counts the tap, never the post or its link. Closing the player sends nothing.

## Dashboards

Eighteen dashboards: one per funnel, the signup funnel and its conversion view, acquisition, cross-flow activation, Investments, passkey results, backup passkeys, wallet geography, the v5 to v6 upgrade, the marketing site, the docs site, and the 2026 Wrapped video, plus the Health panels. Panels are Trends/Funnel insights over the named events unless a HogQL note says otherwise.

### 1. Onboarding

Signup timings and failures. The signup steps are on the onboarding stream, so these panels count events, not devices; the daily step counts are on the Signup funnel dashboard (§1c). Failed actions and the passkey lookup are usage events, sent only with consent.

| Panel                             | Insight                                                                                                                                                                                                                                                                                 | Events                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Wallet entries by source          | Trends, breakdown by `entry` (`direct` \| `link`) — signups entering the wallet, once per account, by direct arrival or shared claim link. Every signup reports; counts are events, not people | `wallet_entered`                                                                                               |
| Completed signups | Trends — completed signups | `onboarding_completed` |
| Time before each Oxide stage      | Trends, avg of `prev_stage_ms` broken down by `stage` (`derive` / `claim` / `broadcast`). The event for a stage fires when that stage starts, so its value is the time since the previous stage (or since the claim started), not the time spent in the named stage | `onboarding_oxide_stage`                                                                                       |
| Golden ticket proof time          | Trends, medians of `wasm_ms` / `witness_ms` / `backend_ms` / `prove_ms` (each phase of the ticket proof on the visitor's device: wasm ready, witness solved, prover set up, proof) and of `total_ms` where `status = ok`. A failed proof reports the phases it finished. It carries no device class: it is sent before the consent answer, and the device class goes only on the consented `tx_timing` and `pxe_boot_completed` | `golden_ticket_proof`                                                                                          |
| Onboarding failures               | Trends, breakdown by `code`, filtered `action` in (`unlock_access`, `claim_tag`, `enter`, `enter_passkey`, `create_account`, `check_pending`, `pending_retry`, `reregister_check`, `identity:unlock`) — the onboarding/entry action names (`enter` is the returning-user passkey entry) | `action_failed`                                                                                                |
| Tag confirmation delay            | Trends, avg `custody_to_confirmed_ms`                                                                                                                                                                                                                                                   | `onboarding_tag_claimed`                                                                                       |
| Find my passkey by tag            | Trends, breakdown by `code` — lookups that found the tag's passkey (`resolved`, which carries no code) beside the `enter:by-tag` failures                                                                                                                                             | `passkey_by_tag_lookup_resolved`, `action_failed`                                                              |

### 1b. Registration deposit

The deposit that registers a new account's tag. Shown, funded, swept and lapsed are on the onboarding stream: every signup reports them, once per registration, with no identifier and no address or amount. Accepted terms and failed actions are usage events, sent only with consent.

| Panel                   | Insight                                                                                                                                                                         | Events                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Deposit intent at terms | Trends, breakdown by `deposit_intent` — who chooses the deposit at the fork. Only signups that reach the terms step report (an invite, a returning visit or a ticket signup; a drawn tag skips it), and only with consent, which is asked after signup, so few do | `registration_terms_accepted` |
| Deposit funding time    | Trends, avg `duration_ms` on funded (reservation start→funded) and swept (funded→swept, the relayer's delay)                                                                           | `registration_deposit_funded`, `registration_deposit_swept`                                                                 |
| Lapsed reservations     | Trends, breakdown by `phase` — reservations that hit their deadline unfunded, seen on the pending step or on Home, once per registration                                                                      | `registration_lapsed`                                                                                                       |
| Registration failures   | Trends, breakdown by `code`, filtered `action` in `registration_deposit` — includes `reservation_lapsed`, `deposit_below_minimum` | `action_failed`                                                                                                             |

### 1c. Signup funnel

Every signup's steps, from the "Create wallet" screen (or, for a golden-ticket signup, its payment link's offer) to the confirmed tag (see [What consent lets the dashboards see](#what-consent-lets-the-dashboards-see)). The rows share one `distinct_id` and carry only the hour, so the panels count events per day, not people. The signup screen counts once per browser tab, so a reload does not count again.

| Panel | Insight | Events |
| --- | --- | --- |
| Signup steps by day | HogQL table: one count per step per UTC day, each row counted once by `uuid` because the hourly send can repeat an hour. Each step is dated to its own hour, so a day's later steps can exceed its earlier ones. `onboarding_tag_drawn` with `shuffle` is a re-roll on the activation card and counts as `shuffles`, not a new draw. A ticket signup's start is its payment link's offer, and its passkey requests count as attempts (both carry `entry` = `ticket`). `accounts` counts only accounts saved with a new passkey (`mode = create`), which an ordinary signup does at Activate account and a ticket signup right after its passkey, so it can trail the passkey creations: an account entered with an existing passkey, as after the reload that follows a session switch, reports `enter` | `onboarding_started`, `onboarding_create_attempted`, `onboarding_tag_drawn`, signup `passkey_ceremony` creations, `onboarding_account_created`, `wallet_entered`, `registration_deposit_opened`, `_shown`, `_funded`, `_swept`, `onboarding_tag_claimed` |
| Landings by source | Trends, breakdown by `source` — Create wallet screens and payment links that offered a ticket (`entry` = `ticket`). | `onboarding_started` |
| Tag choice at passkey | HogQL table: accounts saved with a new passkey (`mode = create`) per `route` (`random` \| `paid` \| `past_user` \| `ticket`) and each route's percent. It is the tag held when the account was saved, at Activate account for an ordinary signup, so `paid` + `past_user` is the share that chose their own. A tag changed after that shows in the name sheet routes | `onboarding_account_created` |
| Deposit addresses by route | Trends, breakdown by `route` (`random` \| `paid` \| `invite` \| `past_user` \| `ticket`) — how the tag whose deposit address showed was got. A registration this browser did not start reports no route; a ticket signup asks no deposit | `registration_deposit_shown` |
| Name sheet opens and routes | Trends — Choose your name sheets opened, by `screen` (`activation` \| `deposit` \| `settings`), and names chosen through it, by `route` (`pay` \| `invite` \| `past_user`) | `name_sheet_opened`, `name_route_chosen` |
| Name sheet verdicts | Trends, breakdown by `status` (`available` \| `taken` \| `blocked`), once per distinct name the sheet checked | `onboarding_handle_checked` |
| Tag changes by day | HogQL table: one count per tag-change step per UTC day, counted once by `uuid` — opened from Settings, route chosen, Change tag confirmed, funding batch mined, new tag registered, and every exit | `tag_change_opened`, `_route_chosen`, `_confirmed`, `_funded`, `_registered`, `_abandoned` |
| Tag-change routes and confirmations | Trends — routes chosen by `route` (`pay` \| `invite` \| `past_user`), and confirmations by `amount_bucket` (the balance's range) and `speed` (`standard` \| `faster`) | `tag_change_route_chosen`, `tag_change_confirmed` |
| Tag-change exits | Trends, breakdown by `step` (`sheet` \| `confirm` \| `account` \| `funding`) and `reason` (`cancelled`, the funding guard's `balance_short` \| `records_pending` \| `savings_held` \| `allowance_short`, `passkey_refused`, `failed`) | `tag_change_abandoned` |
| Failed signup steps | Trends, breakdown by `step` (`draw` \| `account` \| `claim`) and `code`. Passkey failures are on the Passkeys dashboard | `onboarding_failed` |

### 1d. Signup flow

How far signups and tag changes get. The same identifier-free events as §1c, read as step counts and step-to-step ratios over the dashboard's range. A ratio compares two counts in one range, not a group of people followed through, and each step is dated to its own hour.

| Panel | Insight | Events |
| --- | --- | --- |
| Signup conversion | HogQL table, default 7 days: landed → Get started clicks (and ticket passkey requests) → passkeys created → accounts saved with a new passkey (`mode = create`, at Activate account for an ordinary signup; an account entered with an existing passkey reports `enter`) → completed → registration deposit first funded, each with its percent of the step before, and funded as a percent of landings. The flow ends when the registration SIPA receives the deposit; a ticket signup owes none, so it stops at completed. The tag draw is left out because an own-tag or ticket signup skips it | `onboarding_started`, `onboarding_create_attempted`, signup `passkey_ceremony` creations, `onboarding_account_created`, `onboarding_completed`, `registration_deposit_funded` |
| Golden ticket conversion | HogQL table, default 30 days: payment links that offered to pay for an account (a ticket, or the name's own price for a signup sent to the link) → passkey requests the link's signup made → accounts made with a new passkey, each with its percent of the step before, and accounts as a percent of offers. Claiming the payment is not counted. Compare ranges after the ticket flow joined the signup stream only: before that, no offers or requests were reported, and every account reported `mode = create`, an entered passkey included | `onboarding_started` (`entry` = `ticket`), `onboarding_create_attempted` (`entry` = `ticket`), `onboarding_account_created` (`route` = `ticket`, `mode` = `create`) |
| Signup completion by day | HogQL line: Get started clicks (with ticket passkey requests) and completed signups as a percent of that day's landings (with ticket offers) | `onboarding_started`, `onboarding_create_attempted`, `onboarding_completed` |
| Time to sign up | Trends: median and p90 `total_duration_ms` (Create wallet screen to completed), and median `duration_ms` of the account step: the save alone for an ordinary signup, the passkey and the save where they run together | `onboarding_completed`, `onboarding_account_created` |
| Signup passkey outcomes | HogQL stacked bar per day: signup passkey creations by `outcome` (`succeeded` \| `cancelled` \| `refused` \| `failed` \| `abandoned`) | `passkey_ceremony` (`web-signup`, `create`) |
| Wallet in-app browser cards shown | Trends, breakdown by `in_app` (`ios_x` \| `ios_other` \| `android_x` \| `android_other`): the "open this in your browser" card's first display per page load per `when` (`up_front` before any passkey request, `after_miss` after a failed one), on the `screen` (`enter` \| `onboarding`). Displays, not people | `onboarding_in_app_shown` |
| Wallet in-app browser card taps | Trends, breakdown by `control` (`open_link` \| `copy_link` \| `update_link`): every tap on the card's controls. Leaving through the app's own menu sends nothing, so taps are neither a floor nor a ceiling on people who left | `onboarding_in_app_exit` |
| Wallet phone hand-off shown | Trends, breakdown by `os`: the QR code and link that "Your phone" opens on the sign-up sheet where this computer can't reach a phone (the browser reports no hybrid transport). Every showing counts, so Back and Continue again count twice. Displays, not people. A paylink's sign-up hands over the paylink itself; any other sign-up, the home page with the visit's invite | `onboarding_phone_handoff_shown` |
| Wallet phone hand-off taps | Trends, breakdown by `control` (`copy_link` \| `back`): every tap on the panel's Copy link and Back. Scanning the code sends nothing, so taps are not a count of people who moved to the phone | `onboarding_phone_handoff_exit` |
| Registration deposit conversion | HogQL table: addresses shown, funded, swept and lapsed, with funded as a percent of shown and swept as a percent of funded | `registration_deposit_shown`, `_funded`, `_swept`, `registration_lapsed` |
| Tag-change conversion | HogQL table: opened → route chosen → confirmed → funded → registered, each with its percent of the step before, plus every exit | `tag_change_opened`, `_route_chosen`, `_confirmed`, `_funded`, `_registered`, `_abandoned` |
| Time to change tag | Trends: median `duration_ms` from confirmed to funded, and from funded to registered | `tag_change_funded`, `tag_change_registered` |

### 1e. Acquisition

Every acquisition step carries `channel` (the link landed on) and `source` (utm tag, else referrer), kept for an hour (`web-wallet/src/lib/trafficSource.ts`). `site` is a wallet link on zk.money's own website, which marks it `via=site`; its `source` is still the website visit's own. `welcome_back` is a link that opens the past-user check (`?welcome-back`), from the site or not, and it lasts the attribution hour: the website link, paylink or ticket the signup passes through does not replace it. A hand-off to the phone's browser carries it as `via=welcome_back`. `unknown` is an older build.

Acquisition events can also carry `utm_medium`, `utm_campaign`, `utm_content`, and `referring_domain`. The wallet and API accept only the values in [`LANDING_ATTRIBUTION_VALUES`](../../packages/core/src/constants/index.ts). Add campaign labels there before using them in links. The domain comes from the browser's referrer, not the `ref` query parameter, even when a link has UTM tags. An absent field can mean there was no value, the value was not approved, or the event predates these fields.

| Panel | Insight | Events |
| --- | --- | --- |
| Acquisition steps by week | HogQL table: landings, signup screens, first Create wallet clicks, accounts saved with a new passkey, wallet entries, login screens, logins, and accounts per landing. Each row counted once by `uuid` | `landing_viewed`, `onboarding_started`, `onboarding_create_attempted`, `onboarding_account_created`, `wallet_entered`, `login_opened`, `login_succeeded` |
| Accounts by link type | HogQL stacked bars: accounts saved with a new passkey per week by `channel`, `ticket` counted with `paylink` | `onboarding_account_created` |
| Accounts by source | HogQL stacked bars: accounts saved with a new passkey per week by `source`, X posts and ads together, Telegram, Discord and Reddit as `communities` | `onboarding_account_created` |
| Link types, landing to account | HogQL table, last 30 days, per `channel` and `source`: landings, signup screens, accounts, logins, accounts per landing | as above |
| Referred share of accounts | HogQL line: the share of each week's accounts that landed on a shared link (`invite`, `paylink`, `ticket`, `request_link`, `split_link`, `pay_page`) | `onboarding_account_created` |
| Signups and logins by week | HogQL bars: accounts saved with a new passkey and logins on the login screen | `onboarding_account_created`, `login_succeeded` |
| Login failures | HogQL table, last 30 days, by `method` (`chooser` \| `pinned`) and `code` | `login_failed` |

### 2. Send (contact send + pay-a-request + split bills)

| Panel                             | Insight                                                                                                                                                                              | Events                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Contact-send funnel               | Funnel: contact → amount → send, with `send_submitted` filtered `fulfills_request = false` — fulfilling sends enter via `request_opened` and never emit steps 1–2                    | `send_contact_selected` → `send_amount_confirmed` → `send_submitted` |
| Send duration                     | Trends, percentiles of `duration_ms` (confirm→mine); all sends, fulfilling included. A send whose receipt was not back when the sheet closed carries `in_flight` and no duration                                                                                                  | `send_submitted`                                                     |
| Send count by amount range        | Trends, breakdown by `amount_bucket` — counts sends, not the funds sent                                                                                                              | `send_submitted`                                                     |
| Request creation                  | Trends by `source`: a contact request, or a request link the first time it is copied, shared or shown full screen — a separate panel because `request_created` fires on the requester's device while open/pay/decline fire on the payer's, so a distinct_id funnel cannot join them | `request_created`                                                    |
| Pay-a-request funnel (payer side) | Funnel, breakdown by `source` (`contact` / `link` / `pay_page`, the standing pay page a scanned payment code opens); an Ethereum payment carries `route = ethereum`                                                                                                                                   | `request_opened` → `request_paid`                                    |
| Decline rate                      | HogQL: `request_declined` / (`request_paid` + `request_declined`) per week, over contact requests only: links and the pay page cannot be declined                                                                                                           | `request_declined`, `request_paid`                                   |
| Created→paid rate                 | HogQL: weekly count(`request_paid`) / count(`request_created`), contact requests only — a cross-device _rate_, not a per-request join. Links are left out: a code shown and scanned in person is paid without being handed out                                                                       | `request_created`, `request_paid`                                    |
| Split bills                       | Trends, weekly: `split_created` on the requester's device once a split is saved, and `request_opened` and `request_paid` filtered `split = true` on the payers'. Counts from different devices, not a funnel. A payer with no account reports nothing | `split_created`, `request_opened`, `request_paid` |
| Splits by number of payers        | Trends, weekly, breakdown by `shares`: the payers a split lists besides its requester (`1` to `4`, or `5+`). `split_created` also carries the total's `amount_bucket` | `split_created` |
| Split share funnel (payer side)   | Funnel, both steps filtered `split = true`, breakdown by `source`: `contact` is a share the payer was tagged in, opened in their wallet; `link` is a share opened from the split's link. A declined share sends `request_declined` with `split` too | `request_opened` → `request_paid` |
| Send failures                     | Trends, breakdown by `code`, `action` in (`contact:send`, `contact:request`)                                                                                                         | `action_failed`                                                      |

### 3. Withdraw

| Panel                | Insight                                                                     | Events                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Withdraw funnel      | Funnel, broken down by `asset`: `main` for dollars, or the investing asset's id, `eth`, for Ether from Investments. Every step carries it, and rows from builds before it have none and are `main`. A dollar `withdraw_opened` carries `method`: `picker` when the method picker shows on its own, or `etherfi` for an ether.fi withdrawal. A dollar withdrawal opened straight on an address sends none. Ether's Withdraw sheet sends it with no `method`. Ready and finalized read `eth` off the record's unwrap. Savings moves, paylink claims, registration and migration intents and the gas leg of a split withdrawal send no ready or finalized step | `withdraw_opened` → `withdraw_confirmed` → `withdraw_submitted` → `withdraw_finalization_ready` → `withdraw_finalized` |
| Time until ready to finalize | Trends, percentiles of `since_confirm_ms`: from the withdrawal's start, before its proof and submission, until the L1 leg can be finalized. Despite the property name, it does not start at the L2 confirmation | `withdraw_finalization_ready`                                                                                          |
| L1 wait time         | Trends, median and p90 of `l1_wait_ms`: from ready to finalize until finalized on Ethereum | `withdraw_finalized`                                                                                                   |
| Self-finalize share  | HogQL: `withdrawal_self_finalized` / `withdraw_finalized` per week, leaving out `kind` = `savings` / `paylink`          | both                                                                                                                   |
| Withdraw failures    | Trends, breakdown by `code`, `action` = `withdraw:submit`. Ether's are on [Investments](#4b-investments) | `action_failed`                                                                                                        |
| Swap exit outcome    | Trends, breakdown by `kind` (`withdraw` / `savings` / `paylink`; unset on older builds) and `reason` (`stuck`; `unswappable` on older builds)                     | `withdrawal_swap_executed`, `withdrawal_swap_recovered`                                                                |
| Swap exit failures   | Trends, breakdown by `code`, `action` in (`withdrawal:swap-execute`, `withdrawal:swap-recover`) | `action_failed`                                                                                     |

### 4. Deposit (SIPA)

| Panel                    | Insight                                                                                                                                                                                               | Events                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Deposit funnel           | Funnel over plain deposits (`registration` events left out): screen opened → the address sheet shows an address → funded → swept, broken down by the `asset` of the address shown: `main` for dollars, `eth` for the Ether sheet. Add money's open carries no `asset`, since the coin is not picked yet; the Ether sheet's open carries it. A swept address sends one `deposit_swept` per balance its sweeps reached, an Ether sweep being one onto the asset's portal. Rows from builds before `asset` have none and are `main`. An outside transfer is caught as funded only while the deposit or Ether sheet is open; swept counts every claimed deposit, receive codes included | `deposit_sheet_opened` → `deposit_address_shown` → `deposit_funded` → `deposit_swept` |
| Address source split     | Trends, breakdown by `address_source` on `deposit_address_shown` (`pool`, `filling` = a pool fill still proving, `derived`; older builds send `pooled`) and by `funding` on `deposit_funded` (connected-wallet send vs external transfer caught by the funding poll) | `deposit_address_shown`, `deposit_funded` |
| Derive fallback          | Funnel over the empty-pool path only: a coin picked when the pool had no address, so one is derived and published | `address_resolve_started` → `address_resolve_succeeded` → `address_published` |
| Time before each resolve stage | Trends, avg `prev_stage_ms` by `stage`: time since the previous stage (or since the resolve started), not time spent in the named stage                                                     | `deposit_resolve_stage`                                                               |
| Publish latency          | Trends, percentiles of `duration_ms`                                                                                                                                                                  | `address_published`                                                                   |
| Resolve/publish failures | Trends                                                                                                                                                                                                | `address_resolve_failed`, `address_publish_failed`                                    |
| Recovered and self-swept deposits  | Trends, breakdown by `reason` (`registration` = manual registration sweep, `stuck` = plain deposit, `unsweepable` = recovered because the relayer can never sweep it, `registration-quote` = refund of a registration deposit whose quote ran out, `stranded` = a token left at a deposit address that no row offers to recover)                                 | `deposit_recovered`, `deposit_self_swept`                                             |

### 4b. Investments

Investments, an investing asset's page, the coin picked in Add money, and the Ether deposit and withdraw funnels. Every event rides the usage stream, so it counts consenting browsers only. The chain counts every Ether deposit and its amount on the asset's portal, consent or not; these panels add who looked, picked, started and gave up.

| Event | Props | Fires |
| --- | --- | --- |
| `invest_opened` | none | Investments shows, once per mount, open or still coming soon |
| `invest_asset_opened` | `asset` | An investing asset's page shows, once per asset per mount |
| `deposit_coin_picked` | `coin` (`dai`, `usdc`, `usdt`, `eth`, `weth`, `other`), `network` (`ethereum`, or `other` for a bridge network), `asset` | Each coin picked in Add money's pickers, before the flow follows it. A pick that lands in an investing asset carries its id, any other `main`. Paying a request from an outside wallet sends none |
| `deposit_sheet_opened`, `deposit_address_shown`, `deposit_funded`, `deposit_swept` | `asset` = `eth` on the Ether sheet | As in [Deposit](#4-deposit-sipa). The Ether sheet's `deposit_funded` carries no `amount_bucket`: its ranges count whole tokens, so nearly every Ether deposit would read `<5`, and the chain holds the amount |
| `withdraw_opened`, `withdraw_confirmed`, `withdraw_submitted`, `withdraw_finalization_ready`, `withdraw_finalized` | `asset` = `eth` from the Withdraw sheet | As in [Withdraw](#3-withdraw). No `method` and no `amount_bucket` |
| `action_failed` | `action` = `invest:withdraw`, `code` | An Ether withdrawal that failed |

| Panel | Insight | Events |
| --- | --- | --- |
| Investments and asset page opens | Trends, weekly devices, breakdown by `asset` | `invest_opened`, `invest_asset_opened` |
| Add money coin picks | Trends, breakdown by `coin` | `deposit_coin_picked` |
| Ether deposit funnel | Funnel, each step `asset` = `eth` | `deposit_address_shown` → `deposit_funded` → `deposit_swept` |
| Ether withdraw funnel | Funnel, each step `asset` = `eth` | `withdraw_opened` → `withdraw_confirmed` → `withdraw_submitted` → `withdraw_finalized` |
| Ether withdraw failures | Trends, breakdown by `code`, `action` = `invest:withdraw` | `action_failed` |

`asset` is `main` or an investing asset's profile id. A new investing asset adds its id to the API's `FORWARDED_PROPS`, or its events reach PostHog without `asset`. `withdraw_finalization_ready` and `withdraw_finalized` send `eth` for every unwrap, since the unwrap pays out wrapped ether alone: an investing asset under another id needs them to read its id from the record instead. The `tx_timing` and `proving_*` events keep `flow: withdraw` for both kinds of withdrawal.

Linkability. Ether deposits are public and, at first, few. An `eth` event sent close to an Ether transfer to a deposit address can help match that device's events to the Ethereum address that sent it. The event's time does most of that: a dollar `deposit_funded` already fires within seconds of its transfer, and deposits are few of either kind. `asset` narrows a match only when deposits of both kinds land together. Savings accepts the same exposure with `vault`, and so do these events. What would reduce it: send `deposit_funded` and `deposit_swept` without `asset`, since the funnel takes it from Address shown, or send no `deposit_funded` from the Ether sheet.

The hand-made "zk.money growth" dashboard counts `deposit_funded` as repeat deposits, Ether deposits included, unless its owner filters on `asset`.

### 5. Paylink (degraded copy)

Two streams that are never joined. `paylink_funnel` is the delayed copy of `paylink_events`: one event per lifecycle stage under the link's second-HMAC id, exported about 24 hours after the stage, timestamped at UTC midnight of its original day, and carrying no `platform`, so a Today range or a `platform = web` filter hides it. The create and visitor events are ordinary device events. Both need the browser's consent (see [What consent lets the dashboards see](#what-consent-lets-the-dashboards-see)). Panels over `paylink_funnel` are titled (delayed).

Lifecycle stages: `created` (the funding transaction mined), `link_opened` (the /link page or Home's claim prompt showed the link), `claimed` (the escrow was spent on L2 by this browser's claim — into an account, or to an Ethereum address by a signed-in claim or a no-account cash-out; the L1 payout is the withdraw funnel's, on the device stream) and `refunded` (the creator cancelled in the refund window or reclaimed after expiry). An Ethereum claim is saved as its burn starts and sent when the burn's withdrawal record shows it mined; the browser sends it at most once, also after a recovered burn or a reload, and like every wallet event the POST is not acknowledged, so a network failure can still lose it. `amount_bucket` is a range, or `unknown` when the browser could not read the amount: every `link_opened`, a claim whose note read failed, a refund without its create row.

| Panel                       | Insight                                                                                           | Events                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Lifecycle funnel (delayed)  | Funnel over `paylink_funnel` by `stage`: `link_opened` → `claimed`, per link. A first-time visitor's open and a claim made without consent are missing, not drop-off | `paylink_funnel`                                                                         |
| Paylinks created (delayed)  | Trends, unique links per day at the `created` stage                                                | `paylink_funnel` (stage=`created`)                                                       |
| Claimed paylinks (delayed)  | Trends, unique links per day at the `claimed` stage, with or without an observed open. Only consenting browsers send it, so it is fewer than the on-chain claims | `paylink_funnel` (stage=`claimed`)                                                       |
| Refunded links (delayed)    | Trends, unique links per week at the `refunded` stage                                              | `paylink_funnel` (stage=`refunded`)                                                      |
| Time-to-claim buckets       | Trends, breakdown by `time_to_claim` (`<1h` / `<1d` / `<1w` / `>=1w` / `out_of_order`) — created → claimed, not opened → claimed, at hour resolution; a claim whose creation was never observed carries no bucket | `paylink_funnel` (stage=`claimed`)                                                       |
| Paylink create funnel       | Funnel (realtime, `/events` side). The middle step is the review sheet opening, once the amount and options are entered. It ends at the create click: a created link exists only in `paylink_funnel`, which is never joined to a device | `paylink_create_opened` → `paylink_create_amount_confirmed` → `paylink_create_submitted` |
| Create clicks vs created links | Trends, weekly: create clicks (retries count again) beside unique created links. Two separate counts from unjoined streams, not a conversion rate; the latest days of created links arrive 24 to 48 hours late | `paylink_create_submitted`, `paylink_funnel` (stage=`created`)                           |
| Visitor route split         | Trends, breakdown by `choice` (`account` vs `ethereum`) and `ticket` (whether the network offered to pay the registration; unset on an Ethereum choice made before that was known) | `paylink_visitor_chose`                                                                  |
| Ticket signups paused       | Trends, weekly — ticket signups that went on without their ticket because the network paused tickets | `paylink_ticket_paused`                                                                  |
| Paylink failures            | Trends, breakdown by `action` and `code`, `action` in (`paylink:create`, `paylink:claim`, `paylink:claim-l1`, `paylink:reclaim`, `paylink:cancel`, `paylink_settle`). A user cancellation is not a failure (it is `proving_cancelled`), and `error_reported` counts reports people submit, not failures | `action_failed`                                                                          |

Precision counterpart: weekly open→claim conversion lives in Postgres
(`paylink_open_to_claim_weekly`, k=5 floors, `zkmoney_reporting` only). The PostHog panel trends the
shape; the view carries the number.

### 6. Activation (cross-flow)

Across flows: does a device reach funding and a send, and how fast. Real
per-device reads — every step carries the persistent anonymous device id, except the signup screen loads in Wallet page loads. Week-active devices anchor
on `pxe_boot_completed` (fires every wallet boot), which keeps the identifier-free campaign/paylink
streams out of the denominator. A new wallet is first seen at its first boot after consent, which is asked once onboarding ends; its signup steps are on the Signup funnel dashboard (§1c). "First" in these panels means first observed: a first event is looked up over all exported history, and events before consent or from another browser are not seen. The HogQL panels follow the dashboard date and property filters for the rows they report (boot weeks, or the week of the first observed funding), never for the first-event lookups.

| Panel                       | Insight                                                                                                                                                                                                  | Events                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Wallet page loads (lower bound) | Trends formula `A + B`, daily: Create wallet screen loads (`entry` ≠ `ticket`), sent without consent and with no identifier, plus wallet boots from consenting browsers. Event counts, not devices: the two streams cannot be joined, so this is a sum, not a funnel. A lower bound: a visit from a browser without consent that skips the Create wallet screen sends nothing, and a consenting browser with no wallet counts twice there. Before 2026-10-15 the signup loads also needed consent, so a range across that date jumps | `onboarding_started`, `pxe_boot_completed` |
| Wallet boot → deposit → send (30 days) | Funnel, 30-day window — the ULT-719 "started → deposit → payment" sequence, per device; funding and the send can lag the boot by days, so the steps can span several visits and this is not a session. A send is a contact send or a request payment; a paylink or a withdrawal does not count. A new wallet is seen from its first boot after consent | `pxe_boot_completed` → `deposit_swept` → `send_submitted` |
| First observed send share   | HogQL: devices that booted that week whose first observed send also lands that week / that week's booted devices — the numerator is a subset of the denominator by construction                          | `send_submitted`, `pxe_boot_completed`                    |
| Time to first observed funding | HogQL: per device, first observed `pxe_boot_completed` → first observed `deposit_funded` (p50/p90 hours), with the time to the first swept deposit alongside, by week of funding — ULT-354's headline metric, reframed boot→funded since the web has no install; a device funded before its first observed boot is excluded | `pxe_boot_completed`, `deposit_funded`, `deposit_swept` |
| First observed swept deposit share | HogQL: devices that booted that week whose first observed `deposit_swept` also lands that week / that week's booted devices — stands in for a first receive on purpose: no dedicated first-receive event exists | `deposit_swept`, `pxe_boot_completed`                     |

### 7. Passkeys

Every passkey action in the launch campaign and the web wallet ends in at most one
`passkey_ceremony` event: ceremony, outcome and reason, provider, whether a credential was created,
route, request count (`prompts`), attempt number, last request duration (`elapsed`), on laptop
creations the phone-route check (`phone_reach`) and the sign-up sheet's option (`choice`), on failed rows that ended on a thrown value the
thrown value's name from a closed list (`error_name`, never its text), on phone rows what the
browser answered about a built-in authenticator (`platform_authenticator`, read once per page load),
which password-manager script wraps the page's passkey creation (`extension`, read as the row is
sent), what the page-start lock did to the browser's own `create` and `get` (`native_lock_create`,
`native_lock_get`, read the same way), on assertions where the passkey was made as its user handle claims (`made_on`), device
class, and OS and browser families with majors. The values are the closed list in
`packages/core/src/passkeyTelemetry/index.ts`.

This data comes from two collection methods, and `platform` tells them apart. A passkey step that the
signup flow opened is identifier-free and no consent is asked for it — `campaign-web` on the
campaign, `web-signup` in the wallet. Both are stored at hour precision and sent to PostHog in
hourly batches under the distinct id `anonymous`, once the hour has closed. Every other passkey step
in the wallet — signing in, unlocking, approving an ordinary transaction — is `web`: it goes through
the consent-gated channel with the per-browser id, in real time, and only from a browser that
agreed. The rule is about what opened the attempt, not which screen someone is on: a signup funded
by a payment link counts as signup even when it finishes on the home screen, and a registration
deposit swept by hand stays behind the opt-in even though it happens mid-signup.

Every panel is HogQL and applies the dashboard's date and property filters, so filtering `platform`
separates the three. The four headline numbers default to the last 7 days; panels marked campaign or wallet below filter it already. Rate panels compute a numerator and a denominator
per group, then hide groups whose denominator is under 5 events. A chart draws at most seven series;
complete results are in a table.

| Panel | Insight | Events |
| --- | --- | --- |
| Passkey attempts | Big number, headline: actions that showed at least one passkey request (`prompts` `1` or `2+`) | `passkey_ceremony` |
| Passkey success rate | Big number, headline: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| First passkey attempt success | Big number, headline and launch loss: `succeeded` / `attempt = 1`, abandoned first attempts included, unlike Passkey success rate | `passkey_ceremony` |
| Credentials created | Big number, headline: `credential_created = yes`, whatever the final outcome | `passkey_ceremony` |
| Campaign creation share by provider, weekly | 100% stacked bar per week, provider policy: campaign `create` actions with `credential_created = yes` (any final outcome) per provider / all providers that week. Seven series: the top four named providers, `other` (every remaining named provider), `not_reported` and `unknown`, which are never folded | `passkey_ceremony` (campaign) |
| Wallet signup creation share by provider, weekly | The same chart for the wallet's own signups, ranked within its own volume. Identifier-free, so it counts creations and cannot be read per person | `passkey_ceremony` (wallet signup) |
| Creation share by provider, complete | Table, provider policy: every provider, including `not_reported` and `unknown`, with count and share per week **and front**, so one front's volume never sets the other's denominator | `passkey_ceremony` (both fronts) |
| Refusals by reason and provider | Table, provider policy: `refused` counts, reason rows × provider columns | `passkey_ceremony` |
| Phone-reach refusals by browser version | Table sorted by rate, browser floors: `reason = phone_unreachable` / laptop `create` and `sign_in` actions per OS × browser × browser major | `passkey_ceremony` |
| Laptop sign-ups by phone check | Table, laptop routes: laptop `create` attempts per OS × `phone_reach` × route, so creations on this computer's own manager (`same_device`) sit beside the phone and the key, with successes, first-request closes (nothing created, one prompt) split under 10 s / 10 s or more, and follow-up closes (after a passkey was made) | `passkey_ceremony` |
| Laptop route share by browser | 100% stacked bar per browser, segmented by route, laptop routes: laptop actions with `prompts` ≥ 1 per route / per browser | `passkey_ceremony` |
| Laptop outcome by browser and route | Table, laptop routes: success, cancel, refusal and failure rates with counts per browser × route / laptop actions with `prompts` ≥ 1 | `passkey_ceremony` |
| Success rate by OS and browser, weekly | Line per OS × browser pair for the seven pairs with the most actions, breakage detection: `succeeded` / actions with `prompts` ≥ 1, excluding `abandoned` | `passkey_ceremony` |
| Success rate by OS and browser, current week | Table, breakage detection: the same rate for every pair in the current calendar week, which a wider date filter does not extend | `passkey_ceremony` |
| Campaign passkey step outcome split | Stacked bar per day by outcome, launch loss: campaign passkey actions, including those that ended before a request. Recent days are creations — the campaign no longer signs anyone in — and the `sign_in` filter only reaches days before that change | `passkey_ceremony` (campaign) |
| First passkey attempt success, weekly | Line, launch loss: `succeeded` / `attempt = 1`, abandoned first attempts included | `passkey_ceremony` |
| Sign-in second-request rate | Weekly line, launch loss: `sign_in` with `prompts = 2+` / `sign_in` with `prompts` ≥ 1 | `passkey_ceremony` |
| Last request duration by route | Stacked bar of `elapsed` buckets per route × outcome, breakage detection: `prompts = 1` actions only, because `route` describes the first answered request and `elapsed` the last | `passkey_ceremony` |
| Wallet transaction-approval outcomes by flow | Stacked bar per flow by outcome, breakage detection: wallet `approve_tx` actions | `passkey_ceremony` (wallet) |

PostHog SQL charts stack bars only vertically, so the route share is a vertical bar per browser.
Chart groups that pair two fields join them into one label, such as `macos · safari` or
`phone_qr · succeeded`.

Caveats:

- **Campaign pings arrive in hourly batches.** The API sends a campaign ping to PostHog only after
  its UTC hour has closed, on the first 15-minute run at least five minutes later, so it arrives up
  to about 80 minutes after it was sent when nothing is waiting. A run sends at most 24 hours, so a
  backlog drains over several runs, and an hour PostHog refuses holds up every hour behind it (see
  the recovery note below). Each closed hour goes out whole and shuffled, every ping at the hour
  with an event id that does not follow arrival order, so the order in which different visitors'
  pings arrived is not recoverable — but `attempt` still says which try each ping was inside one
  visit, which matters most in a sparse hour. Campaign panels do not include the current hour. A
  ping sent again after an unacknowledged delivery keeps its event id, hour, event name and distinct
  id; PostHog treats such copies as duplicates but merges them only eventually, so a count can
  include both for a while. Wallet signup rows (`web-signup`) ride those same batches, and so do
  the onboarding events (see [What consent lets the dashboards see](#what-consent-lets-the-dashboards-see)) and
  the hand-off diagnostics; only the consent-gated `web` rows arrive in real time.
- **Only `in_app_cancel` is certainly the user's choice.** `prompt_closed` is the browser's
  `NotAllowedError`, which covers a user dismissal, a timeout and "no eligible passkey" alike.
- **`error_name` is the name of the value the attempt threw, kept only when listed, on failed rows
  only.** One name can stand for several causes, and a dismissal and a timeout are both
  `NotAllowedError`, so cancelled rows carry no name; `elapsed` gives context (a timeout sits in
  the longer buckets) without settling it. A
  front's own error reads `other` unless its name is listed: a `TypeError` thrown by the front's own
  code after the request reads `TypeError`, so read that name with `reason` and the release before
  blaming the browser. `platform_authenticator` is what the browser claimed, once per page load,
  not what the request met; a row sent before the read settled carries none.
- **`extension` is the wrapper's class as the row is sent, named by two markers.** A call is
  scripted unless its source is the browser's own print, `function create() { [native code] }`
  (a bound function or a Proxy prints without the name on Chrome, Edge, Brave and Firefox; Safari
  keeps a bound function's name and misses it). The word `fallbackRequested` names Bitwarden and the word
  `hints` 1Password, so `other` is every script the markers do not name, a 1Password build they
  miss and a native-printing wrapper such as Dashlane's included, and `none` is a method that
  printed as the browser's own or a source the page could not read. An absent prop is a row from a
  front built before the prop, a row the API projected before it listed the prop, or a reader that
  threw outside the classifier or answered off the list, never `none`. It is not the provider that answered and not a count
  of people. A fall in `1password` with a matching rise in `other` across a release is the signal
  to re-capture 1Password's wrapper. An own `create` on `navigator.credentials` that is not the
  browser's own method is read as a script whatever it prints (Firefox prints an extension's
  exported function as a named native), unless the page's lock recorded `applied` for it.
- **`native_lock_create` and `native_lock_get` are what the page-start lock did to the browser's
  own `create` and `get`, read as the row is sent.** `applied` is the browser's method frozen in
  place before any extension could replace it; `restored` is the browser's method, still on the
  prototype, put back over a wrapper a page script had assigned on the instance before the page's
  own scripts ran (Bitwarden's and Proton Pass's on Chromium, where their page scripts run at
  document start and always win the race; a restored Proton Pass wrapper is also kept aside and
  answers the backup add and the assertions that name this computer, which the props do not show);
  `skipped_accessor` is an accessor already on the property when the page started,
  whatever its configurability and whoever put it there (1Password installs one before any page
  script; the prop does not name the vendor); `lost_race` is every case the slot was not the lock's
  to take: an override the prototype's method cannot replace (a prototype patch like Dashlane's,
  or a non-configurable own value), a definition the container refused, a print the page could not
  read; `unsupported` is a page with
  no WebAuthn. Read them with `extension`, which classes the `create` wrapper only: `applied` with
  `none` on `native_lock_create` is an extension kept out or none installed, `skipped_accessor` with
  `1password` is 1Password in place as expected, and `lost_race` with a vendor on
  `native_lock_create` is that vendor's script beating the lock, the count that decides whether a
  clean-realm fallback is worth building. `native_lock_get` has no vendor beside it; a `lost_race`
  there says only that something held `get` first. An absent prop is a row from a front built
  before the props, a row the API projected before it listed them, or a page with no record for
  that call.
- **`phone_reach` sizes laptops that cannot reach a phone; it does not explain closed QR sheets.**
  It is what the browser answered (`ok`, `no_hybrid`, `unknown`) on a laptop creation the check
  let start. A `no_hybrid` laptop is offered only a security key, so every closed QR sheet reads
  `ok` or `unknown`; whether a switched-off radio reads `no_hybrid` is not known. It is empty on
  phones, on rows from builds before it, and on the wallet's steps-sheet cancels. A cancel before
  any request is sent once per page load, so its `phone_reach` is that first cancel's. The
  campaign's "What happened?" answers (campaign dashboards) are the direct read on why sheets close.
- **`made_on` is what the creating page claimed, read back from the handle at sign-in.** It is
  present when the attempt's first answered request was an assertion whose handle had been read by
  the time the row went out: `sign_in`, `unlock`, `approve_tx` and `untracked` rows, never a
  `create` row whatever requests it made, so a wrong-key panel filters on the ceremony. An
  allow-list assertion may return no handle, and then the row has none. `unknown` is a passkey made
  before the handle carried it, by the iOS app, by a creation that wrote nothing, or by a laptop
  whose steer was suppressed (the e2e build). Every value names the device class, OS family and
  route the creating page asked for, never which authenticator answered, and nothing verifies it.
  On a laptop that route is the one the sheet asked for, so `*_qr` from Safari, Firefox or any
  browser on Windows, whose one "phone or a security key" option asks for another device, means
  phone or key, and `*_local` may
  be a security key picked under This computer; a `create` row's `route` is the route the answer
  came back on. It rides the row's own channel: the wallet's enter and unlock rows carry it only
  with consent, while onboarding, hand-off and campaign rows carry it identifier-free. It is also
  the watch for a passkey made on a Mac that later reads wrong: `sign_in` and `unlock` rows refused
  as `passkey_mismatch` or `no_wallet_for_passkey` with `made_on = mac_local`. The signal is
  partial, for the reasons above, and does not separate that case from the known bug with a passkey
  made on an iPhone.
- **Three refusal reasons belong to a laptop creating on its own manager.** `apple_below_floor` is
  an Apple Passwords answer the wallet cannot keep: one the policy does not admit (Chromium
  reporting macOS 14 or earlier, or a Windows row), or one with no key material on a row that
  admits it (Safari or Firefox, which report no macOS version, on macOS 14 or earlier),
  `provider_unnamed` an answer whose id the browser withheld or zeroed, and
  `local_route_mismatch` another device answering a request for this one. All three come after a
  passkey was made (`credential_created = yes`), so each is an orphan passkey the user was told
  about; `apple_below_floor` on macOS 14 is the macOS 15 floor being hit, not a defect, while one
  on macOS 15 or 26 is unexpected and worth a look. The event carries the major version only
  (`os_major`), and only from Chromium; sign-in and unlock rows carry no patch version either, and
  say where the passkey was made only through `made_on`, described above.
- **Provider is reported only on creation.** Assertions carry no AAGUID, so sign-in, unlock and
  approval events report `unknown`.
- **`not_reported` readings are hypotheses.** An all-zero AAGUID names no provider (security keys
  under `attestation: "none"` report one); panels always show its raw share.
- **OS versions are as reported.** iOS versions come from the user agent, where iOS 26 Safari
  reports 18; macOS, Windows and Android majors come only from client hints.
- **Browser families are as detected.** Brave is counted only when its brand is exposed, so Brave
  counts are incomplete, and Brave's majors are Chromium's.
- **Attempts are per page load.** `attempt = 1` is the first action in a page load that showed a
  request, and a reload counts from 1 again. A refusal before any request is sent once per page
  load per ceremony and reason.
- **An attempt number can be spent on an event that never arrives.** An action that showed a
  prompt takes its number even when it sends nothing — a screen replacing a running attempt
  suppresses it — so the first event of a page load can report `attempt = 2`. Read `attempt = 1`
  as "nothing counted before it", not as "the user's first try".
- **An action that never asks and succeeds sends nothing.** The wallet's arrival probe and the
  campaign hand-off's attempt on page load take a key already in hand, with no prompt. Succeeding
  there is no ceremony, so no event is sent; only a refusal that material itself earns is, with
  `prompts = 0`. Success counts therefore cover prompted actions only.
- **Prompt counts follow the attempt that asked.** `prompts`, `route` and `elapsed` describe the
  requests an attempt made, and both fronts name the attempt behind each request, so a creation
  replaced mid-ceremony keeps its own prompts rather than lending them to the attempt that replaced
  it. Two exceptions, both narrow: a request made with no attempt running is its own `untracked`
  event, and a second unlock that joins an unlock already asking is reported as that first attempt.
- **Who lands in the signup numbers, besides first-time signups.** A browser that turned analytics
  off in settings is still counted there: the ping carries no identifier of ours, so the switch is
  not what permits it — but that is not what the person pictured, so read the number as "signup
  steps", not "people who agreed to be counted". An existing wallet with no `@name` registering one
  also walks back through signup, so its ceremony lands here. That last one is narrower than it
  sounds: the creation-share panels count only ceremonies that actually made a credential, and a
  name registration is an assertion, so it moves attempt counts, the mix of routes and first-attempt
  success rather than provider share.
- **What is missing from them.** Three passkey steps happen during signup and are not counted as
  signup, because of the label their attempt carries — or the absence of one. A signup that cannot
  find its key recovers through the sign-in screen, labelled `enter`. A registration deposit swept
  by hand is labelled `deposit`. The registration refund path opens no attempt at all, so its
  requests are reported separately with no flow, or not at all when it succeeds from material
  already in hand; if another attempt happens to be open, the request joins that one and is counted
  wherever it is. The first two are consent-gated, so neither appears unless that person consented.
- **Three ways into a wallet signup, pooled together.** Starting from the wallet, being handed over
  from the campaign, and opening a payment link and choosing to receive it into an account. The
  numbers do not separate them.
- **The campaign no longer signs anyone in.** Its sign-in sends the person to the wallet, where the
  account lives, so `campaign-web` rows are creations and every sign-in belongs to the wallet.
- **The 5-event floor is display-only.** Rate panels hide small groups, but the raw events stay
  queryable by PostHog project members.

Staging check (operator, not CI): seed with `pnpm posthog:seed --env staging --dry --prune` first and read what it would remove, then `pnpm posthog:seed --env staging --prune`. The seeder matches insights by name. A panel whose spec lists its former names is renamed in place; a renamed panel without them — the wallet creation chart among them — leaves its predecessor published beside the new one until `--prune`. Then send a fixture set to the staging `/events`
endpoint that includes a `SecurityError` creation, a created credential followed by a cancelled
chained assertion, a failed create followed by a successful sign-in in one page load, a group under
5 events, more than seven provider groups, and deliberately unequal route volumes (for example 990
`phone_qr` and 10 `security_key` actions on one browser). Run each panel's query with its date
filter, then open the seeded dashboard and compare the rendered values with the query results,
including series count, percentage formatting, axis assignment, and the values after a date-filter
change. Campaign fixtures reach PostHog only after their hour has closed; wait for them first.

Apply migrations `010_posthog_passkey_cursor.sql` and `023_past_user_check_forward_index.sql` before
deploying the API. They add the cursor and the index the hourly send reads; without them the send
logs `[posthog-passkey] forward failed` every run and sends nothing, while ingest is unaffected.

A new sign-up event ships in this order: the migration, then the API on every replica, then the
wallet, then the dashboard seed. An API that does not
know an event's name stores it on the generic path, with the request's user agent and exact time,
and the hourly send never picks it up once its hour has passed. The release workflow publishes the
wallet only after the backend roll when both are in one run.

Recovery (campaign send): the job keeps its state in the single `posthog_passkey_cursor` row —
`next_hour`, the oldest hour not yet sent, plus `attempts` and `last_error`. Its structured logs
name the service and the metrics environment:

| Log `event` | Meaning |
| --- | --- |
| `posthog.passkey.hour_blocked` | PostHog did not acknowledge that hour. It is retried every run and every later hour waits behind it; `hours_waiting` counts them. Alert on repeated attempts. |
| `posthog.passkey.rows_behind` | Rows arrived in an hour already sent. They are never sent; Postgres keeps them. |
| `posthog.passkey.hour_truncated` | The hour held more rows than the job ships (200,000). The rest stay in Postgres only. |
| `posthog.passkey.cursor_stale` | Another writer moved the cursor mid-run; the run stops and the next one resumes. |

Postgres holds every row either way, so a block is recoverable: fix the cause (usually the capture
key or a quota) and the next run drains the backlog. To step over an hour that can never be
accepted, move the cursor past it by hand — its rows are then never sent:

```sql
UPDATE posthog_passkey_cursor
SET next_hour = timestamptz '2026-09-16T10:00:00Z' + interval '1 hour',
    attempts = 0, last_error = 'skipped by operator';
```

### 7b. Backup passkeys

Every backup passkey event is a consent-gated wallet usage event, on the `web` channel like the wallet's other usage events and never on the signup stream, with closed values only. `backup_passkey_add` is one per attempt to add a backup passkey, sent when the add step settles. `backup_passkey_sign_in` is one per sign-in whose answering passkey is a backup. A backup add runs on a ceremony the passkey tracker does not watch, so it never writes a `passkey_ceremony` row.

| Prop | Values | Sent on |
| --- | --- | --- |
| `outcome` | `succeeded`, `cancelled`, `refused`, `failed` | both |
| `provider` | the `passkey_ceremony` provider slugs | both |
| `device_bound` | boolean: no other device can read the passkey; absent when its backup flag was not read | both |
| `prf_at_create` | boolean: the creation returned key material with no second prompt; absent before a passkey was made | adds |
| `reason` | `provider`, `no-prf`, `key-no-prf`, `unverified`, `other-credential`, `same-manager` (saved in the password manager that holds the sign-up passkey) | refused adds |
| `aaguid` | the lowercased AAGUID, only when `provider` is `other` and the id is unlisted | both, Postgres only |
| `windows_release` | `10` or `11`, from Client Hints; absent where the browser sends none, such as Firefox or any other OS | adds |
| `choice` | where the passkey is saved: `phone`, `phone-or-key`, `key`, `1password`, `proton`, `computer`, or `none` without a picker | adds |
| `attempt` | `1` or `2+`: the add attempt in this sheet | adds |
| `route` | `enter` (the sign-in screen) or `unlock` | sign-ins |

Caveats:

- **`succeeded` on an add means the whole add step finished**, not only that a passkey was made. A refusal or failure after the passkey was made still names its provider and `prf_at_create`; a saved passkey whose response could not be decoded names its provider without `prf_at_create`; one before any passkey reads `provider = unknown`.
- **On an add, `choice = computer` is the picker's password manager option**: whichever manager answers on this computer, unless 1Password's extension answers the page, which reads `1password`.
- **A sign-in's provider is the one this browser recorded for the key**, so it usually reads `unknown`: assertions carry no AAGUID.
- **A sign-in on /enter reports from the moment the backup's envelope opens.** A prompt closed before that sends nothing, since nothing yet says a backup answered; unlock knows its key up front and reports the prompt too. A key that opens an account other than the tag's is `refused`.
- **`windows_release` is the release only.** Client Hints' Windows `platformVersion` is 13 or more on Windows 11; the build number and the raw version never leave the browser.
- **`aaguid` stays in Postgres.** The API never forwards it to PostHog (`STORED_ONLY_PROPS` in `packages/backend/zkmoney-api/src/routes/events.ts`).
- **Both events carry geography** like the other consented wallet events.
- **The API must roll before the wallet.** PostHog gets a row only when the API knows its event at ingest, and a prop only when the API has its export rule then. Nothing replays rows stored earlier. The release workflow rolls the backend first when both ship in one run.

`backup_rotation_unreadable` is sent once each time an account session opens its rotations and a saved row fails its record check, for the first such row, since the read stops there: usually once per page load. The wallet keeps that row as it was. Until a build reads it, that account cannot add or finish a backup passkey on this device, its payment links, Savings and link claims wait, and so do its deposit-address broadcasts, so deposits to new addresses wait too. It carries `phase`, the row's phase or `unknown`; `outcome`, its latest funding's outcome (`pending`, `never-sent`, `mined`, `swept`, `reverted`, `dead`), `none` when it lists no funding, or `unknown`; and `unswept`, a boolean, absent when the row's flag is malformed. A row with `unswept`, or a `pending` or `mined` funding, may have funds at its deposit address, and recovering them needs the salt that row holds. Nothing else of the row is sent. A row whose text does not parse sends nothing.

The funnel's fifteen events follow an account from the add to the account protected by both passkeys, and on to funds found at its earlier address. `backup_rotation_phase` reports each phase once per add attempt, across page loads (front-core `engine/backupFunnel.ts`). The backup's approvals (the account change, its funding and the move) write `passkey_ceremony` rows with `flow = backup`.

| Event | Props | Sent on |
| --- | --- | --- |
| `backup_sheet_opened` | `from` (`settings_row`, `activity`; older builds also `home_card` and `settings_card`), `screen` (`keys`, `blocked`, `low_balance`, `unavailable`, `first_passkey`, `approve`, `adding`, `finish`, `done`, `recovery`, `failed`, `unreadable`) | The Passkeys sheet opened, on its first screen |
| `backup_add_tapped` | none | A1's Add tapped, every tap, the sheet closed while it loads included |
| `backup_add_checked` | `entry` (`ready`, `blocked`, `low_balance`, `unavailable`, `first_passkey`, `unreadable`); on a blocked entry `block` (`first_passkey`, `registered`, `route`, `savings`, `withdrawal`, `link`, `upgrade`, `migration`, `balance`, `pieces`, `synced`, `uses`) and `blocks` (`1`, `2`, `3+`); on `ready` `links` (`0`, `1`, `2+`), the open paylinks | What an Add tap found, at most once per tap: `ready` as Before you start's Continue is tapped, any other entry as the sheet that holds the add opens (`unreadable` also covers a failed time read). A tap that leaves Before you start without Continue sends none |
| `backup_intro_answered` | `action` (`continue`, `back`), `picker` (boolean), `eta` (`<5m`, `<15m`, `<30m`, `>=30m`: the most the add takes from paying; absent until read) | The intro answered |
| `backup_place_chosen` | `choice` and `default` (`phone`, `phone-or-key`, `key`, `1password`, `proton`, `computer`: the pick, and the option the picker opened on), `options` (how many were offered), `windows10_warning` (boolean) | A place picked |
| `backup_pay_submitted` | `speed` (`standard`, `faster`), `faster` (`offered`, `blocked`, `none`), `amount_bucket` (the fee in USD, in the send ranges), `approvals` (`1`, `2-3`, `4+`: the prompts paying takes, one per four intents it signs, the burn's and the moves' it authorizes ahead) | The payment sent |
| `backup_rotation_phase` | `phase` (`signed`, `published`, `funded`, `swept`, `installed`, `rerooted`, `moved`, `done`, `conflict`, `recovered`, `attention`), `attention` (`stranded`, `route`, `corrupt`, `move`, with `phase = attention`), `since_start_ms` (since the attempt's creation) and `prev_phase_ms` (since the phase before it on the path, through any attention between them), both only on the phase the record stands at, and `prev_phase_ms` only when a page saw the phase before it | Each phase reached, once per attempt |
| `backup_step_failed` | `step` (`add`, `approve`, `fund`, `move`, `cancel`, `recover`, `finish`), `kind` (`declined`, `refused`, `credential-too-long`, `changed`, `first-passkey`, `route-not-live`, `route`, `corrupt`, `funding-open`, `not-cancellable`, `deposit-read`, `unknown`), `charged` (`nothing`, `funding`: whether the attempt had taken the funding), `leftover` (boolean: a passkey saved on the device that the account never lists), `phase` | A step failed |
| `backup_cancelled` | `phase`, `from` (`cancel`, `failure_sheet`, `check_passkeys`), `charged` | An attempt cancelled |
| `backup_failure_answered` | `sheet` (`closed`, `refused`, `changed`, `failed`, `fees`, `damaged`, `mismatch`), `control` (`retry`, `phone`, `back`, `cancel`, `keys`, `check`, `report`, `close`) | A failure sheet's control tapped |
| `backup_leave_prompted` | `kind` (`leave`, `cancel`), `answer` (`stay`, `confirm`), `phase` | A leave or cancel prompt answered |
| `backup_block_action` | `block` (as on `backup_add_checked`), `action` (`deposit`, `activity`, `savings`, `migration`, `sign_out`) | A blocked screen's way out tapped |
| `backup_delayed` | `delay` (`route`, `uses`, `late`), `phase` | A paid add held by the route, by the sponsor's uses, or past its time |
| `backup_recovery` | `state` (`held`, `sent`, `recovered`, `empty`), `extra` (boolean: the funding arrived after the backup was added) | The funding held at an attempt's deposit address |
| `account_history_checked` | `result` (`empty`, `found`, `unclaimed`, `incomplete`), `holdings` (`main`, `savings`, `both`, on `found` only) | A check of the account's earlier address for funds |
| `account_history_move_ended` | `outcome` (`moved`, `partial`, `declined`, `refused`, `stuck`, `failed`), `approvals` (`1`, `2-3`, `4+`: the planned count, when planned) | A move of those funds ended |

`phase` on the failure, cancel, leave and delay events is the rotation's phase, `created` included, or `none` before a record exists. A phase an attempt reached while no page was open is reported on the next load, from what its saved record shows.

The seeded Backup passkey dashboard reads them. Its funnels follow one device, so a step taken on another browser, or before this browser's consent answer, is missing from them.

| Panel | Insight | Events |
| --- | --- | --- |
| Backup sheet to protected | Funnel, 30-day window: the Passkeys sheet opening on its keys screen (`screen = keys`), Add tapped, Add found ready (`entry = ready`), passkey added (`outcome = succeeded`), paid, done (`phase = done`) | `backup_sheet_opened`, `backup_add_tapped`, `backup_add_checked`, `backup_passkey_add`, `backup_pay_submitted`, `backup_rotation_phase` |
| Backup add, step by step | Funnel, 14-day window, breakdown `choice` taken from the passkey-added step: Add found ready (`entry = ready`, sent on the same tap as the intro's Continue), passkey added, `signed`, paid, `funded`, `rerooted`, `done` | `backup_add_checked`, `backup_passkey_add`, `backup_rotation_phase`, `backup_pay_submitted` |
| Backup unblocking | Funnel, 7-day window, breakdown `block`: an add found `blocked` or `low_balance`, a way out taken, an add found `ready`, passkey added | `backup_add_checked`, `backup_block_action`, `backup_passkey_add` |
| Where backups are saved | Trends, breakdown `choice` and `default` | `backup_place_chosen` |
| Backup add outcome by place | HogQL, a bar per `choice` stacked to 100% by `outcome`; adds without `choice` are left out | `backup_passkey_add` |
| Backup speed | Trends, breakdown `speed` and `faster` | `backup_pay_submitted` |
| Backup entry blocks | Trends, breakdown `entry` and `block`: what each Add tap found | `backup_add_checked` |
| Backup failures | Trends, breakdown `step`, `kind` and `control` | `backup_step_failed`, `backup_failure_answered` |
| Backup abandonment | Trends, breakdown `kind`, `answer` and `phase` | `backup_leave_prompted`, `backup_cancelled` |
| Backup approval prompts | HogQL, daily wallet `approve_tx` results with `flow = backup`, stacked by `outcome` | `passkey_ceremony` |
| Time to protected | Trends, median and p90 of `since_start_ms` at `phase = done`, and median `prev_phase_ms`, breakdown `phase` | `backup_rotation_phase` |
| Backup delays and stranded funding | Trends, breakdown `delay` and `state`, beside the unreadable rotations | `backup_delayed`, `backup_recovery`, `backup_rotation_unreadable` |
| Backup sign-ins | Trends, breakdown `outcome` and `route` | `backup_passkey_sign_in` |
| Funds at the earlier address | Trends, breakdown `result` and `outcome` | `account_history_checked`, `account_history_move_ended` |

**Removed: Home's backup card.** The bell replaced it, so `backup_nudge_shown` and `backup_nudge_exit` are no longer sent or accepted, and the Backup prompt to protected and Backup card performance panels are gone from the seed. Their stored events are unchanged. The next seed lists both panels as orphans, and `--prune` removes them.

### 8. Wallet geography

Consented wallet events carry two properties that zkmoney-api sets, in the Postgres `events.payload` and in the PostHog copy alike:

| Property | Value | Source |
| --- | --- | --- |
| `geo_country` | ISO 3166-1 alpha-2 code, such as `US` | CloudFront `CloudFront-Viewer-Country` |
| `geo_region` | The first-level ISO 3166-2 subdivision, qualified by its country, such as `US-CA` or `JP-13`. Absent when CloudFront gave no region | CloudFront `CloudFront-Viewer-Country-Region` |

Nothing finer is kept. The raw IP address, city, postal code, coordinates, time zone and ASN are not stored or exported, no identifier is added, the browser is never asked for its location, and the export still sets `$geoip_disable` and turns person profiles off, so PostHog adds no location of its own.

Which events carry them. An event gets them only when it arrives on the wallet's consent-gated channel: its name is one of the wallet's own events (`WALLET_USAGE_EVENTS` in `packages/backend/zkmoney-api/src/routes/events.ts`, held to the wallet's `AnalyticsEvent` list by a test), `platform` is `web`, `ios` or `android`, the session id is a wallet analytics id (a UUID) and the build version is a wallet version. Wallet `passkey_ceremony` results on that channel carry them too. Campaign pings and facts, marketing page pings, docs site pings, signup passkey results, the hand-off diagnostics, paylink lifecycle events and their delayed copy, error reports and feedback never carry them, whatever envelope a request claims. Client-sent `geo_country` or `geo_region` properties are dropped from every event before it is stored.

The consent check itself happens in the wallet: it sends these events only after `analyticsConsent` is on, and never in demo mode. The API cannot see consent. A modified client or a hand-made request with the same envelope would get the country and region of its own connection.

How the value gets there. CloudFront adds its viewer location headers on the wallet distribution's `/svc/*` behavior (managed `AllViewerExceptHostHeader` policy). Because that policy adds them, CloudFront replaces any header of the same name that the viewer sent ([Lambda@Edge restrictions, CloudFront headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-at-edge-function-restrictions.html#lambda-at-edge-restrictions-cloudfront-headers)). The `/svc` proxy Lambda builds its upstream request from scratch and copies only the country and region, and only for `POST /svc/usage/events`, into one `x-viewer-geo` header (`CC` or `CC-RRR`). Malformed or repeated values are dropped. The API's CloudFront forwards `x-viewer-geo`, and the API reads it only behind the ingest key, which only the proxy holds. That CloudFront's WAF redacts `x-viewer-geo` from its logs, because the proxy sends it on every usage event, including those the API keeps no geography for. CloudFront documents that it does not add `CloudFront-Viewer-Country-Region` for requests from the AWS network; it does not say what then happens to a region header the viewer sent.

Coverage. Events stored before the rollout have no geography, and nothing backfills them. A missing country shows as `unknown`. The location is the connection's, so a VPN or relay reports its exit, and one device seen in two countries counts in both.

The dashboard reads only consenting wallet devices. It does not count campaign visitors, first signups before their consent answer, or any signup that declined. It has no dashboard filter, so the other dashboards stay as they are.

| Panel | Insight | Events |
| --- | --- | --- |
| Active wallet devices by country | Table: devices that booted the wallet with analytics on in the range, by the country on that boot, with an `unknown` row | `pxe_boot_completed` |
| Active wallet devices by region | Table: the same boots by `geo_region`, for boots that carry one | `pxe_boot_completed` |
| Deposits and sends by country | Table: per country, devices with each event in the range, counted separately. Not a funnel and not a conversion rate | `deposit_swept`, `send_submitted` |
| Wallet events with a country, weekly | Line: share of the web wallet's events (`platform = web`) that carry a country — the coverage the other panels have, measured on the web wallet | all wallet events |

The tables hide groups under 5 devices, except `unknown`, and the entries, deposits and sends table also blanks each count under 5. That is a display choice for the dashboard, not anonymization: the events keep every value, and project members can query them.

### 9. Upgrade (v5 to v6)

Consenting browsers only (`wallet-features/src/flows/migration/useMigrationFunnel.ts`); the L1 value left in each v5 portal is the total. `source` is the old deployments' labels joined with `+`. Times live in the wallet store per account, so they span page loads but not browsers.

| Event | Props | Fires |
| --- | --- | --- |
| `migration_prompted` | `source`, `action`, `trigger`, `legs` | The offer shown (once per tab), then `upgrade`, `withdraw` or `closed` |
| `migration_started` | `source`, `batches`, `legs` | The first start |
| `migration_stage` | `stage`, `since_start_ms` | The first entry into each stage |
| `migration_step_failed` | `source`, `step`, `kind`, `code` | A stop, a shown error, or a failed check (`step: check`, once per tab) |
| `migration_resumed` | `stage`, `gap_ms` | A later start |
| `migration_completed` | `duration_ms`, `legs`, `sessions` | The end |

Panels: the funnel, prompt answers by `action`, median and p90 duration, median time to each stage, failures by `step`, `kind` and `code`, and restarts.

### 10. Marketing site

The zk.money page (`packages/marketing-web/src/metrics.ts`) sends four identifier-free pings with `platform = marketing-web`: no id, cookie or stored value, no consent prompt, and only closed values. The apex `zk.money` and `www.zk.money` report to production; every other host, previews and localhost included, reports to staging. They carry no geography. The page keeps working when a ping fails or JavaScript is off; with JavaScript off it sends nothing.

`marketing_landing_view.source` is the wallet's traffic source rule (`packages/web-wallet/src/lib/trafficSource.ts`): a known `utm_source`, any other tag as `other`, else the referrer's site. The page also copies the visit's `utm_*` tags, or without a `utm_source` the referrer's host as `ref`, onto its wallet links, so the wallet's `landing_viewed` attributes the arrival to the original source. The wallet treats zk.money hosts as a hand-off, so a visit with neither shows as `direct` there.

The waitlist pages, `/waitlist/`, `/mobile-app/`, `/card/` and `/beta/`, send the same `marketing_landing_view` and `marketing_cta_clicked` with `page` set to `waitlist`, `mobile_app`, `card` or `beta`, and their links' `cta` values start with `waitlist_`. After `POST /v1/waitlist` answers 2xx, the page sends `marketing_waitlist_joined` with the `list` it joined (`general`, `app`, `card` or `beta`), one `interest_app`, `interest_card` or `interest_beta` flag per interest, the visit's `source`, and `campaign`. `campaign` is the visit's `utm_campaign` mapped to `waitlist`, `mobile-app`, `card`, `beta` or `investments`, with any other tag as `other` and none without one. A link inside the wallet app carries `utm_source=wallet`, which the page sends as `source` `wallet`; the wallet's Investments screen links to `/waitlist/?interest=beta&utm_source=wallet&utm_medium=app&utm_campaign=investments`. The event never carries the email or the free-text suggestion; those live only in `waitlist_signups`.

The `/welcome-back` page sends `marketing_landing_view` with `page = welcome_back` once its first paylink count read ends, with `offer` set to what it shows: `left`, `claimed` or `unavailable`. A visit that leaves before that read ends is not counted. Its Verify button sends `marketing_cta_clicked` with `cta = welcome_back_verify` and the `offer` shown at the click, `loading` before the first read ends. The wallet's `past_user_check` reports each check's `outcome` (`passed`, `linked`, `claimed`, `not_found`, `blocked`, `unsigned` or `failed`, or `none` for a registered account's check that earned nothing to show) and whether it earned a paylink that a read found unclaimed (`link`).

| Panel | Insight | Events |
| --- | --- | --- |
| Page views by source | Trends, breakdown `source`. Page loads, not visitors, of every page but `/welcome-back` and the waitlist pages | `marketing_landing_view` without a `page` |
| Clicks by call to action | Trends, breakdown `cta`: the link's place on the page and where it leads (`data-cta` in `index.html`). Every link that leaves the page has one | `marketing_cta_clicked` |
| Film opens | Trends | `marketing_film_opened` |
| Welcome-back funnel per day | HogQL table, last 60 days: `/welcome-back` views and Verify clicks split by `offer` (`left` when paylinks remained, `claimed` when none did), then the wallet's `past_user_check` passes by whether they earned a paylink (`link`), checks that did not pass, the accounts past users made, and the free past-user name picks (`name_route_chosen` with `route = past_user`, sent at the pick, so an abandoned signup's pick counts too). The page streams and the wallet streams are not joined: counts per day, not a per-person conversion | `marketing_landing_view`, `marketing_cta_clicked`, `past_user_check`, `onboarding_account_created`, `name_route_chosen` |
| Waitlist page views | Trends, breakdown `page`. Loads of the four waitlist pages | `marketing_landing_view` with `page` in `waitlist`, `mobile_app`, `card`, `beta` |
| Waitlist joins by list | Trends, breakdown `list`. Signups the API accepted; a repeat signup counts again | `marketing_waitlist_joined` |
| Waitlist joins by source and campaign | Trends, breakdown `source` and `campaign` | `marketing_waitlist_joined` |
| Waitlist joins from the wallet | Trends where `source = wallet`, breakdown `campaign` | `marketing_waitlist_joined` |
| Sections reached | Trends, breakdown `section` (`data-section` in `index.html`): page loads that showed each section, once per load, when half of it is on screen or it fills half the screen. How far down visitors get | `marketing_section_viewed` |

The homepage's tag picker sends `marketing_tag_checked` once per settled check with `tag_result` (`available`, `taken`, `invalid`, or `unknown` when the answer could not be read), `marketing_tag_suggestion_tapped` with the suggestion's `position` (`1` to `3`), and `marketing_tag_claim_clicked` with the `tag_result` at the click. None of them carries the tag. `marketing_landing_view` also carries `referrer`, the referring site mapped by the page to a fixed list (`google`, `x`, `reddit`, `github` and others, then `other`), with none for zk.money's own hosts or no referrer.

The API adds `device_class` (`ios`, `android`, `mac`, `windows`, `linux`, `other`) and `browser_family` (`chrome`, `safari`, `firefox`, `edge`, `other`) to every `marketing-web` ping's PostHog copy, read from the viewer's User-Agent (`packages/backend/zkmoney-api/src/userAgentClass.ts`). The wallet's `/svc` proxy sends it on the usage events route as `x-viewer-user-agent`, because the request it makes carries its own; the API reads that header only into the two buckets and never stores it. The page cannot set them: a value it sends is dropped from the copy and the stored row.

#### Website funnel

The Website funnel dashboard puts the site's pings next to the wallet's signup stream for arrivals the wallet tagged `channel = site` (the `via=site` on every wallet link of the site). The two never join, so each step is a count in the range: site clicks on Create account and on Sign in, wallet landings, `onboarding_started`, `onboarding_account_created` with `mode = create`, and `onboarding_completed` with `named`. The wallet steps arrive hourly and are dated to the hour.

| Panel | Insight | Events |
| --- | --- | --- |
| Website funnel per day | HogQL table, last 30 days: each step's count per day | `marketing_cta_clicked`, `landing_viewed`, `onboarding_started`, `onboarding_account_created`, `onboarding_completed` |
| Website funnel by source | HogQL table: site page loads and the wallet's site steps by `source` | the same, with `marketing_landing_view` |
| Site clicks by button | Trends, breakdown `cta` | `marketing_cta_clicked` |
| Tag picker results | Trends, breakdown `tag_result` | `marketing_tag_checked` |
| Tag picker suggestions and claims | Trends, two series | `marketing_tag_suggestion_tapped`, `marketing_tag_claim_clicked` |
| Site page loads by device and browser | HogQL table by `device_class` and `browser_family` | `marketing_landing_view` |
| Site page loads by source and referrer | Trends, breakdown `source` and `referrer` | `marketing_landing_view` |

### 11. Docs site

The docs (`packages/docs/src/metrics.ts`) send three identifier-free pings with `platform = docs-web`, on the marketing site's footing: no id, cookie, consent prompt or geography. `docs.zk.money` and `download.zk.money` report to production and every other built host to staging. The dev server sends nothing.

| Event | When | Props |
| --- | --- | --- |
| `docs_page_viewed` | Each page the router shows, not a jump within a page | `doc`, `from_doc` (the page counted before it in the tab, none on the tab's first view), `from_search` (opened from a search result: never the tab's first view or a Back or Forward move) |
| `docs_page_depth` | Once per view per depth reached, while the tab is visible | `doc`, `depth`: `25`, `50`, `75` or `100` percent of the article above the screen's bottom edge |
| `docs_searched` | Search text that rests 1.5 seconds or is left by opening a page, once per text per page load | `doc`, `found`, `query` |

`doc` is the doc id in `packages/docs/src/docs.ts`, `search` or `not_found`. A new page must join `DOCS_PAGES` in `packages/backend/zkmoney-api/src/routes/events.ts` to forward; `packages/docs/test/metrics.test.ts` mirrors that list and fails until its copy matches.

`query` holds the search's words and stays in Postgres: the export has no rule for it, and the row is stored without the user agent. The site sends a search only when it is one to six words, each letters only, or up to four letters then up to four digits, as in `erc20` (`searchWords`). That refuses links, numbers, addresses and hashes; a secret made of plain words still passes. Read the words with a floor:

```sql
SELECT payload->>'query' AS query, count(*) AS searches,
       count(*) FILTER (WHERE payload->>'found' = 'false') AS without_result
FROM events
WHERE event = 'docs_searched' AND created_at >= now() - interval '30 days'
GROUP BY 1 HAVING count(*) >= 5 ORDER BY searches DESC;
```

| Panel | Insight | Events |
| --- | --- | --- |
| Docs pages read | Trends, breakdown `doc` | `docs_page_viewed` |
| Docs entries and exits by page | HogQL table per `doc`: views, entries (no `from_doc`) and exits (views no later view names as its `from_doc`). Exits are an estimate at the start of the range, and a dashboard filter on `doc` breaks the table | `docs_page_viewed` |
| Docs reading depth | Trends, breakdown `depth` | `docs_page_depth` |
| Docs pages read to the end | Trends, `depth = 100`, breakdown `doc` | `docs_page_depth` |
| Docs searches by result | Trends, breakdown `found` | `docs_searched` |
| Docs searches by page | Trends, breakdown `doc` | `docs_searched` |
| Docs pages opened from search | Trends, `from_search = true`, breakdown `doc` | `docs_page_viewed` |

### 12. 2026 Wrapped

Consenting devices only. The events are in [2026 Wrapped](#2026-wrapped).

| Panel | Insight | Events |
| --- | --- | --- |
| Wrapped funnel | Funnel within 14 days: pill shown, opened, watched to the end (`depth = 100`), shared on X | `wrapped_shown` → `wrapped_opened` → `wrapped_watched` → `wrapped_shared` |
| Wrapped by day | Trends, unique devices a day for each of the six events | all six |
| How far people watch | Trends, breakdown `depth` | `wrapped_watched` |
| Video load failures | Trends, breakdown `attempt` | `wrapped_failed` |

### Health (pinned to every dashboard)

| Panel                     | Insight                                                                                                                                                                                                                                     | Events                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Proving health            | Funnel-adjacent trends: `proving_cancelled`, `proving_abandoned`, `proving_leave_prompted`, `retry_clicked` by `flow` and by `stage` — use `stage` for the coarse flow phase, which can include signing. Event counts: one operation can send several, and successes are not shown (`tx_timing` with `status = ok` counts them) | proving outcomes |
| Tx phase durations        | Trends, medians of `sync_ms` / `simulation_ms` / `enclave_ms` / `user_witgen_ms` / `kernel_witgen_ms` / `proving_ms` by `flow`. `tx_timing` and `pxe_boot_completed` also carry `cross_origin_isolated` and `hardware_concurrency`, the device class proving depends on, for a breakdown | `tx_timing`                    |
| Failures by code          | Trends, breakdown by `code` — failure counts; attempts are not counted, so this is not a failure rate                                                                                                                                      | `action_failed`                |
| Screening blocks          | Trends by `flow`                                                                                                                                                                                                                            | `screening_blocked`            |
| Repeat use                | PostHog recurring Retention insight, daily, day 0 to day 30: a device joins the cohort of each day it booted and returns on each later day it boots (the persistent device id makes D1/D7/D30 computable). Not retention from signup      | `pxe_boot_completed`           |
| Wallet events by viewport | Trends, breakdown by `viewport` (`sm` / `md` / `lg`), filtered to those values so only wallet events count. Event counts, not devices                                                                                                     | all `/events` events           |
| PXE boot health           | Trends: `pxe_boot_completed` vs `pxe_boot_failed`                                                                                                                                                                                           | both                           |
| Boot identity checks      | Trends: `node_identity_unverified` (L1 gave no identity; the default node taken at its word) vs `profile_rollup_skew` (boot refused: profile and pinned rollup version disagree)                                                           | both                           |

## ULT-719 requirement mapping

| ULT-719 measurable outcome                           | Where it's answered                                                                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session funnel: started → deposit → payment          | Activation §6 — Wallet boot → deposit → send (30 days)                                                                                                               |
| Share of devices reaching first Send/Receive         | Activation §6 — First observed send share; first receive approximated by First observed swept deposit share — there is no dedicated first-receive event              |
| Time-to-action                                       | Tx phase durations + per-funnel duration panels                                                                                                                      |
| Conversion by traffic source (`campaign_id`) | Landings by source (`onboarding_started · source`) and Wallet entries by source (`wallet_entered · entry`); every signup reports |
| Volume counts by path                                | Send count by amount range, Withdraw funnel, Deposit funnel, Paylink lifecycle                                                                                       |
| Withdrawal completion rate                           | Withdraw funnel (`withdraw_submitted` → `withdraw_finalized`)                                                                                                        |
| Paylink landing sessions / conversion                | Lifecycle funnel (consenting browsers); precision in `paylink_open_to_claim_weekly`.                                                                                |
| Retention / repeat use                               | Repeat use panel (persistent anonymous device id)                                                                                                                    |
| Onboarding step funnel + drop-off | Signup funnel dashboard — daily step counts from every signup; counts, not people |
| Paylink creation funnel per step                     | Paylink create funnel                                                                                                                                                |
| Contact send funnel                                  | Contact-send funnel                                                                                                                                                  |
| Pay-a-request funnel + decline rate                  | Pay-a-request funnel + Decline rate                                                                                                                                  |
| Cancel rate on in-flight transactions                | Proving health (`proving_cancelled` / `proving_abandoned`)                                                                                                           |
| Receive / claim / withdraw / deposit completion      | Respective funnels; paylink claims include claims to Ethereum (the escrow spent on L2)                                                                              |
| Proving success/failure, duration, cancel, try-again | Proving health + Tx phase durations                                                                                                                                  |
| Error/empty-state impressions                        | **Not instrumented** — failure counts come from `action_failed` by code (no attempt denominator); state-impression counting would need new events (open in ULT-719)                     |
| Device / breakpoint split                            | Wallet events by viewport (event counts, not devices)                                                                                                                |

Proving outcomes cover an attempt while its initiating screen owns it. `proving_cancelled` records an accepted user cancellation or an in-app exit before handoff or completion; `proving_abandoned` records page teardown during that interval. Normal handoffs to background proving and successful or failed completion emit neither. `proving_leave_prompted` fires when the browser's leave prompt is raised over a running proof, before or after handoff; it carries `flow` only. These events do not confirm that a proof or on-chain transaction was cancelled. The `proving` stage also covers signing in sponsored flows, so it is not a precise proof-execution boundary. Dismissing the passkey prompt is currently reported as a failure, not `proving_cancelled`, so these rates do not include every user abort. Builds before ULT-857 can count normal handoffs as cancellations; use the Postgres `app_version` column to separate those builds when comparing rates. Deployed builds use commit-SHA versions, which the PostHog export drops; that build comparison is not available in PostHog.

## Postgres k=5 views (precision path)

All in `packages/backend/zkmoney-api/src/db/migrations/` — weekly ISO aggregation, groups under five
distinct pids suppressed, readable only by `zkmoney_reporting`:

Every view counts links from consenting browsers only, and `amount_bucket` includes `unknown` for an event whose amount the browser could not read.

- `paylink_funnel_weekly` — pids per week × stage × amount bucket. `link_opened` is deliberately
  excluded: an exact opened cell beside an exact claimed cell would reveal a sub-k complement by
  subtraction; open→claim numbers come only from the jointly-suppressed view below.
- `paylink_open_to_claim_weekly` — opened pids and opened→claimed pids per week × flavor. Both
  counts are **k=5 floors**: rounded down to a multiple of 5, so a published value `v` means "the
  true count is in [v, v+4]" — consumers must treat every value as "≥", never exact. A rate computed
  from two floors is NOT a bound in either direction (5/5 can publish 100% when the truth is 6
  opened / 5 claimed = 83%); the safe conversion-rate interval from floors `Fo`, `Fc` is
  `[Fc / (Fo + 4), min(1, (Fc + 4) / Fo)]`. Flooring is unconditional (not per-regime suppression)
  because exact counts here would recombine with the exact claimed cells other views publish and
  reveal a sub-5 unclaimed complement by subtraction; a floor makes that certification impossible
  while the near-100% regime stays readable (20 opened / 19 claimed reads 20 / 15, never NULL).
  Ordering has hour resolution (`ts_hour` is all the table stores): a claim in an earlier hour than
  the open is excluded, and a same-hour claim counts as after — the same ±1h semantics as
  `paylink_time_to_claim_weekly`'s `same_hour` bucket.
- `paylink_time_to_claim_weekly` — create→claim delta buckets.
- `paylink_expired_weekly` — links created more than 30 days ago with no observed claim or refund. 30 days is the longest claim window the wallet offers (1, 7 or 30 days), and the events carry no expiry, so a 1- or 7-day link appears only once 30 days have passed. A claim or refund made without consent is never observed, so its link counts here too: read it as "unsettled as far as we saw", not as expired links.
- `paylink_orphan_claims_weekly` — claims whose creator never consented.
- `paylink_conflicts_weekly` — contradictory-row poisoning signal (deliberately un-floored). `unknown` beside a range is not a contradiction.

### Paylink export delivery and recovery

The hourly export posts each batch (at most 500 rows, 20 batches a run) directly to PostHog's historical capture path and moves `posthog_paylink_cursor.last_forwarded_id` only over a batch PostHog acknowledged (`{"status":1}` or `{"status":"Ok"}`). A refused batch stays unsent, and every later row waits behind it; Postgres keeps them all. Each event carries a uuid derived from its row id with `POSTHOG_PAYLINK_PEPPER`, so a batch resent after a lost acknowledgement or a failed cursor write has the same uuid, event, timestamp and distinct id, and PostHog deduplicates it (eventually, like every PostHog deduplication). One replica runs the job at a time, through a Postgres advisory lock.

Apply migrations `012_paylink_amount_unknown.sql`, `012a_paylink_amount_check_validate.sql` and `013_posthog_paylink_delivery.sql` before deploying the API. Without 012 this build answers every open (and every claim or refund of unknown amount) with a 500 and logs `[paylink-events] insert failed: 23514`, because the old CHECK refuses the row; builds before this change answered 400. Without 013 each run resends its first batch and then fails with `[posthog-paylink] forward failed: 42703`, so the cursor never moves; ingest is unaffected.

| Log | Meaning |
| --- | --- |
| `posthog.paylink.batch_blocked` | PostHog did not acknowledge a batch. It is retried every hour; `attempts` counts the tries (also stored on the cursor row with `last_error`). Alert on repeated attempts. |
| `posthog.paylink.cursor_stale` | Another writer moved the cursor mid-run; the run stops and the next one resumes. |
| `[posthog-paylink] forward failed: <code>` | A database error; the next run starts again from the cursor. |

To step over a batch PostHog can never accept, move the cursor past it by hand — its rows are then never exported:

```sql
UPDATE posthog_paylink_cursor
SET last_forwarded_id = <last id of the batch>, attempts = 0, last_error = 'skipped by operator';
```

Earlier API builds advanced the cursor before PostHog confirmed anything and dropped a batch after one failed retry, so some rows before the upgrade may never have reached PostHog. They are still in Postgres, but moving the cursor back to resend them also resends rows those builds did deliver, and those copies had no stable uuid, so PostHog cannot deduplicate them. Do not rewind the cursor unless duplicate rows in the degraded copy are acceptable; the k=5 views are unaffected either way. Opens rejected by the route before 012 were never stored and cannot be recovered.

## Error reports (ULT-827)

Each environment's analytics Postgres database stores error reports. The wallet error modal's Report action and the campaign's "Report this issue" link submit to `POST /v1/usage/error-reports`. The wallet scrubs its report first; see [What a wallet report holds](#what-a-wallet-report-holds). In a tier with no `SENTRY_DSN`, each accepted submission creates one `error_reports` row with its metadata and the `report_environment` that the server selects from its deployment tier. A report can carry an `env` device description: device class, OS and browser families and majors, and the passkey provider, in the `passkey_ceremony` vocabulary. When that provider is `other` and the page saw its passkey on this visit, `env` also carries the passkey's `aaguid`, so triage can tell which authenticator it was. Ingest stores a valid `env` in the `env` column and stores NULL for an invalid one; an invalid `env` never rejects the report. zkmoney-api does not export reports to PostHog, including when the environment's capture key is configured. Usage forwarding and the delayed paylink export use that key and are not affected.

The Report click is the submission consent, so it works with analytics consent enabled or disabled. The wallet sends a report-scoped identifier that differs from its analytics identifier, and it sends no reports in demo mode. Campaign reports use `platform=campaign-web`. The campaign cannot read the response, so confirm campaign reports where the tier keeps them, in Postgres or in Sentry, not by their dispatch. Mobile opens the native share sheet, and `/feedback` sends email only; neither creates a report row.

### What a wallet report holds

The wallet sends no raw error text and no raw stack.

- **Message.** For a `WalletError`, its code and its scrubbed detail. For any other error, its scrubbed message. The title is scrubbed the same way.
- **Stack.** The browser parses the stack into frames when the user clicks Report; the parser is Sentry's, loaded on that click, and nothing else of Sentry's runs in the wallet. A frame of one of the wallet's own scripts keeps its path, scrubbed function, line and column. Any other frame, such as an extension's or an inline script's, is sent as `[external]`.
- **The rest.** The error's scrubbed class name, the flow's context tag, the report-scoped identifier, the build version and the `env` device description.

A stored row keeps the class name and the frames as text in `detail`.

`scrubErrorText` in `@obsidion/core/errors` does the scrubbing. It replaces each of these with a label such as `[url]`: user agents, URLs, emails, `@` tags, `0x` values longer than a 4-byte selector or shortened around an ellipsis, and amounts, which are grouped or decimal digits or a number of six or more digits. It keeps a long key or id whole, so that a report can be traced by it: 32 or more letters, digits, `_` and `-` in a row, with a letter among them. It drops text past 4,096 characters. It matches patterns, so it has two kinds of misses:

- **What passes through.** A bare name with no `@`, a whole number under six digits, digits that end a word such as `id1234567`, and a host and path with no scheme. Whatever has the shape of a kept key or id passes too: a raw key, a sign-in token, an address or a hash written with no `0x`, an amount joined to a long name by `-` or `_`, and a number of 31 or more digits with a letter after it.
- **What it takes that is not a secret.** A version such as `2.21.0` becomes `[number]`. So do six or more digits that start an id of under 32 characters. A token that holds `+`, `/`, `=` or `.` is read piece by piece, so a short piece of it that starts with six digits changes too.

The in-app browser notice's report has the user agent as its message, so a scrubbed report holds `[user-agent]` there. Neither a stored row nor a report in Sentry keeps the request's user agent, only the `env` description. The `user_agent` column, which the read view lists, is NULL on rows from current builds, and each deploy's migration run clears it on the classified rows earlier builds wrote.

### Matching a report to analytics

A report shares no identifier with the device's analytics events. The wallet derives the report-scoped identifier and the analytics identifier separately from the device's base id, and neither can be computed from the other. A report can still be matched to those events by what else it carries, by anyone who can read both, in Postgres, PostHog or Sentry:

- **Context and time.** When a wallet action fails, the wallet sends `action_failed` under the analytics identifier, with `action` set to the context tag the report carries, and the Report click follows within seconds. So a stored row keeps only the UTC hour the report arrived in: in `created_at`, in every other time column, and as the passkey snapshot's `takenAt`. A join on context and time finds every device that failed the same step in that hour. In an hour when only one device failed that step, it finds that device. A report sent in the first seconds of an hour has a `created_at` a few seconds from its `action_failed` event, so a join on a few seconds around the hour can find its device.
- **Order.** Within an hour, `id` gives the order in which reports arrived, which can be lined up against the order of the `action_failed` events. A reader of both tables, not of the read view, also gets the order of inserts across them from the system column `xmin`: the last `action_failed` with the report's context inserted before the report is usually its device's.
- **Several reports.** All of a device's reports carry the same report-scoped identifier. The devices that could have sent each of them narrow to the ones they share.
- **Device.** `env` uses the vocabulary of the wallet's `passkey_ceremony` events, which carry the analytics identifier in Postgres and in PostHog. A join on it finds the devices with the same description, with no time needed. A stored row keeps no user agent, in `user_agent` or in the passkey snapshot, because the events table keeps the same header for wallet events.
- **Sentry.** In a tier with `SENTRY_DSN`, Sentry records when it received each report, and the report keeps its context as a tag. A reader of both Sentry and PostHog can match a report to the `action_failed` event sent seconds before it.
- **Unclassified rows.** Each migration run cuts every time in the rows earlier builds stored to its hour and drops their user agent (`026a_error_report_hour_rows.sql`), except in a row whose `report_environment` is NULL. Legacy classification selects those rows by time, so they keep their exact time until it assigns one.

So a report that quotes a tag or an address can lead to its device's analytics history through such a join, for someone who can read both.

### Sentry

With `SENTRY_DSN` set in a tier's zkmoney-api, an accepted report goes to that Sentry project and no `error_reports` row is written. If Sentry refuses the report or does not answer within 5 seconds, the route answers 502 and the wallet's Report button reads Failed. The DSN must be a US-region one, `https://<key>@o<org>.ingest.us.sentry.io/<project>`; the deploy gate stops a tier that has a DSN for any other host, and the service refuses to start with one. The browser never contacts Sentry. [Send error reports to Sentry](../../iac/docs/services.md#send-error-reports-to-sentry) is the runbook for the Sentry settings and a tier's key.

zkmoney-api builds the Sentry event itself (`src/sentry.ts`), so nothing reaches Sentry that this list does not name:

- the message and the title, each scrubbed again;
- the frames, with each function scrubbed again and each path that is not a script path replaced by `[external]`;
- the class name, and the context and the client platform as tags, each only when it is a short name that the scrub would not change;
- the `env` values as `env.*` tags;
- the passkey snapshot as the `passkey` context, without the user agent and with the browser's error message scrubbed, and its reference as a tag;
- the report-scoped identifier as the user id, only when it is UUID-shaped;
- the build version as the release, only when it is `dev`, a commit SHA or a semver;
- the tier's report environment, `staging` or `production`.

It sends no IP address, user agent, URL, cookie or `detail` text, and it tells Sentry not to record the address the event came from. So a report that arrives with `detail`, as the campaign's does, reaches Sentry without it. Frames show source files and lines when the deploy uploaded the build's [source maps](../../iac/docs/web-wallet-hosting.md#source-maps), and the built bundle's names and positions otherwise.

### Reading reports

The cloud console that staff read reports in is deprecated, and no tier has a reader login. The `cloud_console_error_reports` view stays in each database, and its [read contract](../cloud-console-read-contract.md) defines the view columns, the visibility policy and the reader privileges. The view does not include `env`. Counts are submissions, not distinct bugs or users, and reports have no stored severity. Keep the ingestion health checks, and confirm one stored row per accepted Report action.

### Retention

The read view hides reports older than 90 days on every query. zkmoney-api does not delete reports on a schedule. Physical deletion and legacy classification are manual operator commands described in [report maintenance](../cloud-console-maintenance.md). Deleted rows remain in database backups until those backups expire.

### Dormant schema and legacy rows

Keep `report_environment`, the historical migrations, and the `posthog_*` columns and indexes from migration `008_error_report_delivery.sql`. No code reads or writes the delivery columns. Migration 026 sets the default of `posthog_next_attempt_at`, like that of `created_at`, to the hour, and 026a cuts the delivery times of earlier rows to the hour; neither delivers or clears a row. Rows that show pending delivery are not exported; do not deliver or clear them. The migration runner replays every SQL file, so a migration that drops these columns would add and drop them again on every run. Removing them requires a separate migration ledger with a verified baseline for existing databases and fresh-install tests.

Rows with a NULL `report_environment` stay hidden. Only the legacy classification in [report maintenance](../cloud-console-maintenance.md) can assign their environment, from verified provenance and after the environment's cutover record shows that every worker-enabled task has stopped. ULT-829's staging provenance applies only to the database and interval that its evidence identifies.

### PostHog report history

Deployments that ran the report export worker left `error_reported` events and seeded report panels in each PostHog project. The seeder does not define those panels, and the seed specification test fails if a definition is added. Retire these objects in each project after that environment's cutover:

| Object type | Exact name |
| --- | --- |
| Dashboard | Error reports |
| Insight | Latest error reports |
| Insight | Error reports per day |
| Insight | Common reported error categories |
| Insight on the **Passkeys** dashboard | Error reports by provider and browser |

1. Run `pnpm posthog:seed --env <staging|production> --dry --prune` in `packages/backend/zkmoney-api` with operator credentials and save the output. Its orphan list holds insights only, and can include unrelated insights; record the dashboard separately.
2. For each object in the table, record its project ID, object ID, URL and `seeded` tag.
3. Delete exactly those objects by ID in PostHog. Keep the Passkeys dashboard and its other insights. Do not run a mutating `--prune`, which deletes every seeded insight the specification no longer defines, or `--reset`, which deletes every dashboard in the project.
4. Confirm that the usage, Passkeys and paylink dashboards and their remaining insights are unchanged.

Retiring these objects deletes no events. The PostHog project owner decides, for each project, whether to keep the historical `error_reported` events under the project's retention or delete them, including downstream copies such as exports and warehouse destinations. Record the owner, the decision and its date, the event count and time range, and the downstream copies in the cutover record.

### Verification

`pnpm test` in `packages/backend/zkmoney-api` checks report validation, `env` storage, environment routing and the seed specification without Docker. Two suites need a disposable Postgres and `python3`: `scripts/run_test.sh packages/backend/zkmoney-api test:pg` and `scripts/run_test.sh packages/web-wallet test:reports`, each of which starts Postgres beside the suite as a CI3 compose project (`scripts/postgres-suite.sh`), so they need Docker but run none themselves. They run the real zkmoney-api app for staging and production with both capture keys set, submit reports, and assert zero report exports and continued usage and paylink exports. The report suite also reads each accepted report back through that environment's `cloud_console_error_reports` view. Each run gets its own server on a free port, so the suites can run at once. CI3 runs both. The PostHog capture endpoint in these tests is a local test server, so the tests do not show live PostHog behavior.
