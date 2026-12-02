---
title: Launch-campaign metrics — dashboards, thresholds, and the facts forwarder
---

# Launch-campaign metrics — dashboards, thresholds, and the facts forwarder

**Retired.** The launch campaign has closed. The "Campaign — waitlist funnel" and "Campaign — queue mechanics" dashboards keep their history and receive no new events; the seed marks both retired. The API still accepts and forwards the campaign events while the campaign backend sends them. The wallet's own signups are on the Signup funnel dashboard ([dashboards.md](./dashboards.md#1c-signup-funnel)), and the Registration deposit panels no longer carry `kind`.

Environment setup and release procedure: [Metrics environments](./environments.md). The existing project and all pre-release events belong to staging; production uses a separate project.

Companion to [dashboards.md](./dashboards.md) (the wallet funnels). The campaign feeds the shared PostHog project through two pipes: the **identifier-free client pings** (`packages/launch-campaign-web/src/lib/metrics.ts`, ULT-774 — counts only, no ids by construction) and the **server-side facts forwarder** (`packages/launch-campaign-web/src/api/factsForward.ts`, ULT-776), which copies the campaign Postgres milestones as `campaign_*` events. Postgres stays authoritative. Forwarded facts carry day-truncated timestamps, a stable keyed event UUID, a constant `distinct_id` (`campaign`), and closed prop sets — never a handle, address, email, or invite code — so every panel below reads counts and rates, deliberately not per-user paths.

## Campaign routes and what measures them

After a tag is reserved, a user reaches the wallet by one of four routes. The dashboards keep them apart:

| Route | Campaign measurement | Wallet measurement |
| --- | --- | --- |
| Past-user proof earns the tag | `campaign_eligibility_claimed`, `campaign_tag_earned` (`camp=zkmoney`), `campaign_verified_seen` | Registration deposit with `kind=earned_tag`, analytics-consenting browsers only |
| Credited referrals earn the tag | `campaign_invite_reserved` (the friend's first reservation), `campaign_tag_earned` (`camp=invites`), `campaign_tag_claimed_seen` | as above |
| Standard entry: the tag is bought with the deposit | `campaign_wallet_handoff` with `kind=standard` (the click, not a payment) | Registration deposit with `kind=standard`, analytics-consenting browsers only |
| Operator grant | `campaign_access_granted` (`lane=grant\|queue`), `campaign_granted_seen` | as above, by kind |

`FRIENDS_FOR_FREE_TAG` (`packages/launch-campaign-web/lib/rewards/constants.ts`, 1 at this writing) is how many credited referrals earn the tag; a referral is credited when the invited friend first reserves a tag, not when they sign in. An earned tag waives the tag fee but still owes the activation deposit. `access_granted_at` is written only by operator grants and queue promotions: earning or buying a tag never writes it. Nothing writes the `deposit` lane.

`campaign_tag_earned` is a durable milestone: `user.tag_earned_at` and `user.tag_earned_camp` (migration 0020) are stamped once, when the entitlement sync first sees the user in a camp, and never move. The migration backfills tags earned before it from the earlier of the past-user claim and the first credited referral.

The campaign cannot see a payment or an activation. The wallet reports those only from browsers that granted its opt-in analytics consent (`packages/front-core/src/engine/telemetry/usage.ts`; panels in [dashboards.md §1b](./dashboards.md#1b-registration-deposit-deposit-to-skip)), so wallet-side counts are a floor, not every activation.

## Go/no-go thresholds (launch window)

Initial thresholds against the campaign targets — revisit with the growth owner once a week of real
data exists:

| Metric                | Panel                                                   | Pass                                    | Review trigger                                                   |
| --------------------- | ------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------- |
| Total signups         | Campaign signups, running total                         | on pace for **~20,000** by campaign end | cumulative pace under the **7,804 floor** for 3 consecutive days |
| Signups/day by source | Daily campaign signups by source                        | any channel trending up week-over-week  | every channel flat or falling for 7 days                         |
| Ceremony success      | Waitlist funnel `ceremony_success`                      | ≥ 70%                                   | < 50% (check Reserve failures and abandoned attempts)            |

Campaign signups, running total does not plot the ~20,000 target or the 7,804 floor. Compare its total with them by hand.

`ceremony_success` is `campaign_reserved` / `campaign_reserve_started` on the same day. The funnel's `attempt_success` also counts the device-check losses the ceremony never saw; it has no threshold until a week of data exists. Every rate here is a same-day ratio of event counts, not a per-person conversion within a window: the pings carry no identifier to join on.

## Dashboards

Same conventions as dashboards.md: Trends/Funnel insights over the named events unless a HogQL note
says otherwise. HogQL panels follow the dashboard date and property filters.

### 6. Campaign — waitlist funnel (client pings)

| Panel | Insight | Events |
| --- | --- | --- |
| Waitlist funnel | HogQL, day counts: landing → first name check → attempts (and first attempts of a page load) → ceremonies → reserved. `attempt_success` = reserved / attempts; `ceremony_success` = reserved / ceremonies. Both are same-day ratios; a reserve-only retry reserves without a ceremony, so `ceremony_success` can exceed 100% | `campaign_landing_view`, `campaign_name_checked`, `campaign_reserve_attempted`, `campaign_reserve_started`, `campaign_reserved` |
| Landing views by channel | Trends, breakdown `source`, split by `page` (landing vs invite) — acquisition mix at the top of the funnel | `campaign_landing_view` |
| Reserve failures | Trends, breakdown `code` — how attempts end without a reservation | `campaign_reserve_failed` |
| Name-check verdicts | Trends, breakdown `status` — how often the first pick is already taken/blocked | `campaign_name_checked` |
| Fee quote at reservation | Trends, breakdown `fee_waived` — the fee quote when the tag was reserved, before it can be earned; not the final earned-or-paid outcome | `campaign_reserved` |
| Tag screens seen | Trends — page loads of Tag Reserved, Verified, Tag Claimed and Granted, once per load | `campaign_queue_viewed`, `campaign_verified_seen`, `campaign_tag_claimed_seen`, `campaign_granted_seen` |
| Claim hand-offs by screen | Trends — claim hand-off clicks per screen, plus the legacy Launch app series | `campaign_wallet_handoff` (`account=new`), `campaign_launch_app_clicked` |
| Claim hand-offs by route | Trends, breakdown `kind` — the route a claim hand-off carries: `earned_tag` or `standard` | `campaign_wallet_handoff` (`account=new`) |
| Sign-ins and automatic departures | Trends, breakdown `screen` — Sign in clicks and departures of a tag already registered | `campaign_wallet_handoff` (`account=existing`) |
| Hand-off health | HogQL, day counts of three separate stages, never joined: claim departures by transport, wallet page loads by receipt, adopted campaign accounts by key source | `campaign_wallet_handoff`, `handoff_received`, `handoff_adopted` |
| Plain hand-off reasons | Trends, breakdown `plain_reason` — departures whose link carries no sealed material | `campaign_wallet_handoff` (`transport=plain`) |
| Hand-off receipt rejections | Trends, breakdown `rejection` — wallet page loads that refused a sealed hand-off | `handoff_received` (`receipt=rejected`) |
| Tag switches by screen | Trends, breakdown `screen` — "Pick a different tag" clicks | `campaign_tag_switch_clicked` |
| Reminder email clicks | Trends — reminder emails' claim-link opens per day; reopening the email counts again, a reload does not. Counts clicks, not people; no delivery count exists, so no click-through rate | `campaign_reminder_clicked` |
| In-app browser card shown | Trends, breakdown `when` — the "open this in your browser" card in an app's built-in browser, once per page load per `when` | `campaign_in_app_shown` |
| In-app browser card taps | Trends, breakdown `control` — taps on the card's controls, one per tap | `campaign_in_app_exit` |
| In-app browser escapes | Trends, three counts side by side, no ratio — cards shown up front, marked landing views and marked reservations; filter `in_app` for one app | `campaign_in_app_shown` (`when=up_front`), `campaign_landing_view` and `campaign_reserved` (`via`) |
| Laptop help cards shown | Trends, breakdown `sheet_open` — the help card after a laptop's passkey sheet closed with nothing saved, one per close; filter `os` or `sheet_route` | `campaign_phone_help_shown` |
| Laptop help card taps | Trends, breakdown `control` — taps on the help card and its phone-link panel, one per tap | `campaign_phone_help_exit` |
| Why laptop sheets close | Trends, breakdown `close_answer` — answers to the card's optional "What happened?", at most one per page load; read shares, not totals | `campaign_phone_help_answer` |
| Phone link arrivals | Trends, two counts side by side, no ratio — phone page loads from the phone link (the help card's, or a laptop refusal card's) and tags reserved on them | `campaign_landing_view` and `campaign_reserved` (`via=phone_link`) |

**Reservation attempts.** An attempt starts with a Continue click, or a Try again that runs the entry or the reserve again (`src/lib/reserveAttempts.ts`). It sends `campaign_reserve_attempted` and at most one outcome: `campaign_reserved`, or `campaign_reserve_failed` with `taken`, `blocked`, `passkey_cancelled`, `passkey_refused` (a passkey policy refused the ceremony), `passkey_phone_unreachable` (the laptop phone check refused before any prompt), `preflight_cancelled` (the user left the phone check or the phone steps) or `retry`. `campaign_reserve_started` marks an attempt that passed the device checks and began the ceremony; a reserve-only Try again has none. Attempts minus outcomes are attempts still running or left when the page closed. `completion_failed` follows a `campaign_reserved` when the campaign could not record the reserved tag; it is not an attempt outcome. Every attempt ping carries `attempt` (`1` for the first of a page load, `2+` after), so first attempts approximate page loads that tried, and retries are visible. Pings are sent from event handlers and each attempt ends once, so a re-render sends nothing and a callback that resolves after a cancel reports nothing. The Passkeys dashboard's `passkey_ceremony` stays the per-ceremony view; it deduplicates a repeated refusal that showed no prompt within a page load, while this funnel counts each attempt.

**Wallet hand-offs.** `campaign_wallet_handoff` records every departure to the wallet with a closed vocabulary. `trigger`: `click`, or `auto` for the departure of a tag already registered to the user's account, which nobody clicked. `account`: `new` for a claim hand-off of an unregistered tag to the wallet's claim wizard; `existing` for a Sign in click or an `auto` departure. `screen`: `tag_reserved`, `verified`, `tag_claimed` or `granted` for claim hand-offs and automatic departures; `landing`, `verified` or `name_sheet` (the tag picker) for Sign in. `kind` (`standard` or `earned_tag`) is sent only on claim hand-offs. `transport` says how the link carries the passkey material: `sealed` (ciphertext in the fragment, key in a cookie for that click) or `plain`, with `plain_reason`: `sign_in` (a Sign in link carries none by design), `no_material` (this page load made no passkey: a reload, a restored session), `seal_pending` (the click came before the seal was ready), `seal_failed` (no WebCrypto), `no_shared_domain`, or `error` (sealing threw at the click). The hand-off picks the transport once, writes the cookie only when it seals, reports, then leaves, all inside the click. `transport` is the selection, not the receipt. Each click counts, so a double click counts twice; an automatic departure counts once per page load. For the cross-app read, compare these counts with the wallet's Wallet entries by source panel (`wallet_entered` · `entry=campaign`, [Wallet dashboards](./dashboards.md); consenting signups only). The two are compared as totals and never joined per person.

**Hand-off health.** Three separate aggregate stages, each counted where it happens:

1. The campaign's departure and its transport (`campaign_wallet_handoff`).
2. What the wallet page load did with the hand-off (`handoff_received`, `receipt`): `accepted` (sealed material opened and held), `rejected` with a `rejection` (`not_from_campaign`, `malformed`, `no_key`, `no_shared_domain`, `unreadable`, `invalid`, `error`), or `plain` (a campaign claim link with no fragment, the expected fallback).
3. Where the key of an adopted campaign account came from (`handoff_adopted`, `key_source`: `handoff`, `cache` or `ceremony`, and `material`: whether that page load accepted sealed material). `ceremony` with `material=accepted` is material received but not used.

The wallet sends both of its events on the identifier-free signup channel whatever the consent answer: no session id, no viewport, no cookie, closed props. The API stores them without a user agent at the UTC hour, and the hourly job sends them under one anonymous id with the hour as the timestamp.

Coverage:
- `handoff_received` covers each wallet page load on a campaign claim link, and each page load carrying a hand-off fragment, including a rejected fragment the campaign did not send. It does not cover ordinary loads, or a boot that fails before the receipt resolves.
- `handoff_adopted` covers campaign hand-offs (`src=campaign`) whose account adoption completed for the attempt still current.
- Each is sent at most once per page load.

None of the three is a signup. The completed signup stays `wallet_entered` (`entry=campaign`), from consenting browsers only. A hand-off that needs no prompt sends no successful `passkey_ceremony`, so passkey counts cannot measure transfer reliability. That is what this panel is for.

**Pick a different tag.** `campaign_tag_switch_clicked` (`screen`: `tag_reserved`, `granted` or `tag_claimed`) is one click on the link that signs the user out here to start again. It is an intentional restart: not a departure to the wallet, not a failure. The screen and attempt counters keep their per-page-load meaning after a switch. The next Tag Reserved view in the same page load sends no second `campaign_queue_viewed`, and the next reservation reports `attempt=2+`. Neither counter counts unique users or accounts.

**In-app browser card.** `campaign_in_app_shown` counts the "open this in your browser" card once per page load per `when`: `up_front` (the name sheet opened on the card, before any passkey request, because the browser read as an app's built-in one: an iOS web view, Android's `wv` marker, or on an Android phone a Client Hints brand naming the Android WebView or a Chrome below the floor passkey-web keeps as `ANDROID_CHROME_WEBVIEW_FLOOR` whose brands do not name Google Chrome; that card has two shapes: Open in browser for a web view by its marker or brand, or for a Chrome below the floor whose usable Client Hints brands name neither Google Chrome nor the WebView; and Open in browser plus an update line, with a Play Store link, for a Chrome below the floor with no usable brands, which may be either. A Chrome below the floor whose brands name Google Chrome is read as a real Chrome: it gets no card up front and runs the request. The brand split applies only to that version-only match: the marker and the WebView brand are read first) or `after_miss` (a request failed as not supported in a browser the rule did not match; Android only, real Chrome included, since an iPhone browser the rule misses gets the refusal without the way out and sends no card event). `in_app` says which browser: `ios_x`, `ios_other`, `android_x` or `android_other`. `campaign_in_app_exit` counts taps on the card's controls (`control`: `open_link`, `copy_link`, and `update_link` for the Play Store link on the card with the update line), one per tap. A tap is not a departure: the link may do nothing, Copy link leaves the person in the app, taps repeat, and leaving through the app's own menu sends nothing, so taps over cards shown is neither a floor nor a ceiling on people who left and can pass 100%. Rows with `when=after_override`, `control=try_anyway` or `via=try_anyway` come from pages before 2026-10-02, when the Android card offered a way to try in the app; no current page sends them.

**In-app browser escapes.** In a browser the rule matches, the card's link (Open in browser, Copy link, and the page address the app's own menu opens while the card is on screen) carries `via=in_app_card` and the card's `in_app`, with or without the update line. A page load that arrives with them outside a detected app browser is a marked arrival: it removes both from its address, and its `campaign_landing_view` and any `campaign_reserved` carry `via=in_app_card` and the `in_app` it came from. A Chrome below the floor whose brands name Google Chrome is outside one, so an arrival there counts. No `campaign_reserved` is sent inside a browser the rule matches: the name form is out of reach there. A card with the update line carries the mark too, so its marked arrival may follow a Chrome update as well as an escape, and neither count isolates exits or completed updates. A marked arrival is an inferred escape, not a proven one. The marker lasts the page load and the page never stores it, but the browser's history keeps the marked address it loaded. Marked landing views over cards shown up front approximates how many got out, and marked reservations over marked landing views how many reserved. Neither is a floor nor a ceiling. Marked counts rise with Copy link text pasted elsewhere, an app's address shared while the card shows, repeated Open in browser taps (each a new page load), a later visit opened from the browser's history or address-bar suggestions, a paste into an app's browser the rule misses, and several reservations in one page load ("Pick a different tag"). They fall with a reload before reserving, the app's own menu used after the card was closed, an app that drops the query when opening its menu, a browser that restores a campaign session and skips the landing page, and a visitor who reopens the original post's link in a real browser. Cards are counted per in-app page load, so a visitor who returns without leaving adds cards and lowers the share that got out. Reservations over landing views can pass 100%. A marked reservation is the claim server's reservation, before the campaign records it, and not a wallet activation. On a landing view and an `in_app_card` reservation, `in_app` names the app the visitor left, not the browser the event ran in. A filter on `when`, `via`, `source` or `page` empties the series that lack it; `in_app` filters all four. A dashboard-wide `in_app` filter is meant for the in-app panels: elsewhere it keeps only marked landing views and marked reservations, and empties the series of events that carry no `in_app`.

**Laptop help card.** On a laptop sign-up, when the browser's passkey sheet closes with nothing saved (the request was issued, no passkey came back), the page shows a help card instead of returning to the name field: after a close on the phone route, and after a close on the security-key route where the phone check found no route to a phone (`phone_reach=no_hybrid`). `campaign_phone_help_shown` counts every card, so a visitor who closes twice counts twice; the pings carry no identifier and cannot say how many cards one visitor saw. `sheet_open` is the time the passkey request was open, from its first issue to the close (`under_10s` or `10s_plus`): the best stand-in for how long the sheet was visible, not proof of it. `sheet_route` is the route chosen in the app (`phone_qr` or `security_key`), not proof of what the browser showed: hints are advisory, and a visitor may see Windows Hello before closing. `os` is the laptop's OS family, in the `passkey_ceremony` row's values, so one filter works on both. `campaign_phone_help_exit` counts taps (`control`: `try_again`, `phone_link`, `security_key`, and `copy_link` on the phone-link panel); a tap is not an outcome. The card's main button is the phone link on Windows and Linux and Try again elsewhere, so compare `control` shares within one `os`. After a `phone_qr` close, `security_key` opens the sign-up sheet on its key variant and begins a new reservation attempt; the ceremony runs only from that sheet's button, and the visitor may instead take "Use my phone instead" and run the QR route, or close the sheet (`preflight_cancelled`). After a `security_key` close the tap runs the key ceremony at once. `campaign_phone_help_answer` carries the one-tap answer to "What happened?" (`close_answer`: `no_phone`, `no_bluetooth`, `windows_hello` on Windows only, `phone_failed`, `other`), at most once per page load; skipping sends nothing. Only some visitors answer, so read answers as shares, and compare Windows with the Mac baseline.

**Phone link arrivals.** "Sign up on your phone instead" shows a QR code and a copyable link to the page, keeping the invite code and the traffic source, and adds `via=phone_link`. Two cards offer it: the help card, and the refusal card of a laptop sign-up the phone gets past (this computer answered in place of the phone, the browser can't reach a phone or use passkeys on the site, the passkey returned no key material, or the security key is not a supported one). A tap on the help card counts as `campaign_phone_help_exit`; a tap on a refusal card, and Copy link on the panel it opens, send nothing, so arrivals can outnumber `phone_link` taps and `via=phone_link` does not say which card the link came from. A phone's page load that arrives with it removes it from its address and marks its `campaign_landing_view`, and its `campaign_reserved`, with `via=phone_link`. Inside a detected app's browser no tag can be reserved, and an escape from that browser is a new page load marked `in_app_card`, so route 1 is undercounted there. A laptop that opens the link marks nothing. These landing views are extra loads, not new visitors, and a shared link can bring someone new. All reservations over landing views without `via=phone_link` is a rough aggregate, not a conversion rate or a visit count: a reload drops the marker, and reservations are attempt outcomes. Taking the phone route does not guarantee later wallet access on the laptop: a synced copy of the passkey there works, otherwise the phone over QR is needed.

### 7. Campaign — queue mechanics (forwarded facts)

| Panel | Insight | Events |
| --- | --- | --- |
| Daily campaign signups by source | Trends, breakdown `source` — campaign accounts created per day, before the tag is reserved; the targets are running totals | `campaign_signup` |
| Campaign signups, running total | Trends, cumulative from the first account creation; the 7,804 floor and the ~20k target are not plotted, so compare the total with them by hand; a dashboard date filter restarts the total at its first day | `campaign_signup` |
| Signups by referral status | Trends, breakdown `referred` — invite-attributed vs organic account creations; counts, no share | `campaign_signup` |
| Invite visits and signups by day | HogQL — invite link visits (requests, not people) beside the account creations credited to them, per day, with `signups_per_visit`; each event is dated to its own day, so this is not the conversion of a group of visitors and can exceed 100% | `campaign_invite_visited`, `campaign_invite_converted` |
| Referral credit | HogQL — invited account creations beside the credits they became (the friend's first reservation); credit dates lag creation dates, so compare cumulatively | `campaign_invite_converted`, `campaign_invite_reserved` |
| Referred signup ratio, weekly | Trends formula `A / B`, weekly — invite-attributed account creations per account creation; both series are `campaign_signup`, so a source filter applies to both. A same-week aggregate, not an inviter cohort, and not a K-factor: it does not count the new signups each signup brings in | `campaign_signup` |
| Tags earned by route | Trends, breakdown `camp` (`zkmoney` = past-user proof, `invites` = credited referrals) — by the day the campaign first saw the tag earned | `campaign_tag_earned` |
| Operator grants by lane | Trends, breakdown `lane` (`grant` = operator batch, `queue` = queue-front promotion) — operator access only; grants made before lanes were stamped carry no `lane` | `campaign_access_granted` |
| Verification split | Trends, breakdown `category` (`past-zk-user \| aztec-sale`), split by `awarded` — "both" needs the per-user Postgres query below; the campaign offers only the past-user proof now | `campaign_eligibility_claimed` |
| Reward mix | Trends, breakdown `type` — **label `share-tag-on-x` "client-asserted (soft)"** in the panel description: it stays self-reported until real share verification lands (ULT-453 scope) | `campaign_reward_awarded` |
| Push deliveries and clicks by day | HogQL — deliveries and clicks per day, each dated to its own event, with `clicks_per_delivery`: not a per-broadcast CTR, and it can exceed 100%; delivered counts are self-reported by service workers, so a missing delivery means unknown, not failed | `campaign_push_delivered`, `campaign_push_clicked` |
| Entry routes per day | HogQL, counts only — reservations beside tags earned by each route, claim hand-off clicks by route, and operator grants. Two unjoined streams by date, never a per-person conversion | `campaign_reserved`, `campaign_tag_earned`, `campaign_wallet_handoff`, `campaign_access_granted` |

### Filters, windows and ratios

Every campaign HogQL panel applies `{filters}` in each `from events` scope and seeds an explicit default date range (`-30d` for the waitlist funnel, `-60d` for the facts panels), so the dashboard's date range and property filters constrain it like the Trends panels. A property filter drops every event that lacks the property. A ratio is therefore computed only between events of one stream whose numerator carries every property its denominator carries: a source filter on the waitlist funnel empties both sides instead of producing a false zero. Pings carry `platform` and facts do not, so a `platform` filter hides the facts panels. The facts panels count `distinct uuid, event, timestamp` so a resent fact counts once before PostHog merges its copies. The seed test (`packages/backend/zkmoney-api/test/posthog/posthogSeed.test.ts`) checks each rule against `CAMPAIGN_EVENT_PROPS` in the seed spec.

### Historical comparability

- **Waitlist funnel.** `ceremony_success` continues the old reserve conversion, including its one quirk: a reserve-only Try again counts in the numerator without a ceremony. `attempts`, `first_attempts` and `attempt_success` start when the campaign ships `campaign_reserve_attempted`; earlier days show none.
- **Reserve failures.** Before the attempt lifecycle, passkey policy refusals and completion failures counted as `retry`, and device-check refusals and preflight cancels sent nothing.
- **Hand-offs.** Before `campaign_wallet_handoff`, only the Granted Launch app click sent an event (`campaign_launch_app_clicked`, the legacy series). The Buy your tag, Verified and Tag Claimed buttons, Sign in, and automatic departures sent nothing, so hand-off counts before the release are incomplete, not low.
- **Hand-off transport and health.** `campaign_wallet_handoff` rows from builds before `transport` carry none; Hand-off health counts them as `not_reported`. `handoff_received`, `handoff_adopted` and `campaign_tag_switch_clicked` start with this release, with no backfill.
- **In-app browser card.** From the release that shows the card before any passkey request, a page load in an app's built-in browser that the rule matches sends no `campaign_name_checked`, no reservation attempt and no `passkey_ceremony` (until 2026-10-02 the Android card offered a way to try in the app, and those loads could send all three). Attempt-based success rates rise from that day without more people being helped, and each escape to Safari or Chrome adds a second `campaign_landing_view`. Marked landing views include some of those extra views but cannot be subtracted to deduplicate landing totals: unmarked escapes (an `after_miss` card, a menu that drops the query, reopening the original link) add views too, and a shared marked link can be someone else's first view. The two card events and `via` start with that release, with no earlier count of the after-failure card.
- **Laptop help card.** From the release that shows the help card, laptop passkey attempts are expected to fall as visitors take the phone link, and each phone-link arrival adds a landing view. Judge the change by reservations, not by laptop success rates. The three help-card events, `sheet_open`, `sheet_route`, `close_answer`, the campaign `os` prop and `via=phone_link` start with that release.
- **Fee quote.** `campaign_reserved.fee_waived` always meant the quote at reservation. It was labelled as the free-window share of paying users; read it only as the quote.
- **Tags earned.** Tags earned before migration 0020 carry the backfilled date: the earlier of the past-user claim and the first credited referral.
- **Facts copies.** Facts forwarded before the stable UUIDs have random PostHog UUIDs and cannot be deduplicated. A run that failed after an earlier stream's batch was accepted resent that batch, so counts from before the release can include duplicates.
- **Removed panels.** Queue → granted → launch and Reserve → granted → launch treated the operator grant as the step every entry passes through, and their same-day ratios as a 7-day conversion. Their data is unchanged; the panels are replaced by the route panels above.

### Passkey results

The campaign's passkey step (creation, including the laptop phone-reach check) sends one `passkey_ceremony` ping per attempt. Signing in no longer runs a ceremony here — it sends the person to the wallet, where the account lives — so campaign rows are creations. Its panels share the **Passkeys** dashboard with the wallet's passkey events; panels, rate definitions and caveats are in [dashboards.md §7](./dashboards.md#7-passkeys), and the campaign-only panels filter `platform = campaign-web`.

The wallet reports its own signups on the same footing, under `platform = web-signup`: no identifier, no consent asked, the same hourly batches. Nothing about the campaign's own collection changes.

## Data-quality caveats (write these into panel descriptions)

- **Share-on-X is client-asserted.** `campaign_reward_awarded · type=share-tag-on-x` and the
  `tagShared` UI state are self-reported until real verification ships — a soft number, labelled as
  such wherever it appears.
- **Seeded rows must be flagged.** If "fake numbers" seeding of the join counter or queue positions
  ever ships, seeded rows must carry a flag the forwarder strips or labels — otherwise every
  acquisition panel above is poisoned. Today no seeding exists; the forwarder treats every row as
  organic.
- **Counts, not people.** Campaign pings share the distinct id `anonymous` and forwarded facts share the constant `campaign`; PostHog can trend and ratio them but never build per-user funnels or conversion windows — that is the privacy design, and per-user questions belong in campaign Postgres (below). A reload, a retry or a second click counts again.
- **Day truncation.** Fact timestamps are truncated to the day; intra-day ordering questions are
  Postgres questions.
- **Passkey pings count attempts, not people.** `passkey_ceremony` pings carry no identifier, and
  the API stores them at hour precision with no id of any kind; the distinct id `anonymous` is
  attached when they are sent. A visitor who retries counts once per attempt. Shuffling and the
  shared hour stamp keep one visitor's pings from being ordered against another's, but `attempt`
  (1 / 2 / 3+) orders the tries inside one visit, so in a sparse hour two pings from the same visit
  can be told apart.
- **Passkey pings arrive in hourly batches.** Each closed UTC hour reaches PostHog whole and
  shuffled, every ping at that hour, up to about 80 minutes after it was sent when nothing is
  waiting — a run sends at most 24 hours, so a backlog drains over several runs. Campaign passkey
  panels never include the current hour, and a resent ping keeps its event id. Wallet signup pings
  ride the same batches; the wallet's consent-gated passkey events forward in real time. Details in
  [dashboards.md §7](./dashboards.md#7-passkeys).

## Postgres precision queries (authoritative store)

Verification split including "both" (unanswerable in PostHog without per-user ids):

```sql
select case
    when past_zkmoney_user and aztec_token_sale_participant then 'both'
    when past_zkmoney_user then 'past-zk-user'
    when aztec_token_sale_participant then 'aztec-sale'
    else 'none' end as split,
  count(*)
from "user" group by 1;
```

Reservations per week and how many of those users earned the tag, by route, within 7 days of their latest reservation (`user.reserved_at` moves on a re-reserve; a tag earned before it counts):

```sql
select date_trunc('week', u."reserved_at") as week,
  count(*) as reserved,
  count(*) filter (where u."tag_earned_camp" = 'zkmoney'
    and u."tag_earned_at" <= u."reserved_at" + interval '7 days') as earned_past_user_7d,
  count(*) filter (where u."tag_earned_camp" = 'invites'
    and u."tag_earned_at" <= u."reserved_at" + interval '7 days') as earned_referral_7d,
  count(*) filter (where u."access_granted_at" is not null) as operator_granted
from "user" u where u."reserved_at" is not null group by 1 order by 1;
```

Referred signup ratio over exact attribution:

```sql
select date_trunc('week', u."created_at") as week,
  count(*) filter (where u."referred_by_invite_code" is not null)::float / count(*) as referred_signup_ratio
from "user" u group by 1 order by 1;
```

## Operating the forwarder

- **Local / bastion:** `pnpm facts:forward [-- --dry | --reset [--include-legacy] | --limit N]` reads `DATABASE_URL`, the selected environment’s capture token, `POSTHOG_HOST` and `FACTS_UUID_KEY` from `.env`. `--dry` checks the key against the database and reports per-stream counts without sending or writing anything; `--reset` rewinds every stream to its floor and sends the facts after it again (see Reset and recovery).
- **Deployed:** `pnpm facts:forward:aws <staging|prod> -- [flags]` invokes the dedicated `launch-campaign-facts-<env>` Lambda inside the VPC; dev uses the API task. The hosted worker reads its selected PostHog destination, including a tier-specific host override when set, from the tier's zkmoney-api SSM tree and its UUID key from the facts SSM parameter on every invocation. The normal backend deployment publishes the worker ZIP after Terraform creates it. The staging schedule runs hourly. The production schedule starts when a protected release applies this configuration. An absent capture token in the API task disables forwarding, which is the dev default; the dedicated worker requires its selected capture key.
- **Failure recovery:** the shared facts failure queue receives Scheduler events that could not be handed to Lambda and accepted Lambda events whose handler failed. Scheduler makes two bounded delivery retries; Lambda makes zero function-error retries. Inspect the queue and the facts Lambda's sanitized logs, fix the cause, then invoke the operator command again. The worker-error and failure-queue alarms cover failures; an invocation-absence alarm becomes active only when the schedule is enabled.
- **Idempotency:** each stream runs in its own transaction under the advisory lock: it reads its `(last_ts, last_id)` cursor in `posthog_facts_cursor`, sends one batch of at most `--limit` facts (5,000 by default) and advances the cursor only after PostHog accepts the batch. A failed stream keeps its cursor and the run goes on to the next stream; the run then fails with a message that names each failed stream with its error and lists every stream's count (`FactsForwardError`), and earlier streams keep their progress. Every event carries a UUID derived from its stream and row id (an HMAC under the facts key) and the row's day-truncated timestamp. A batch sent again after a lost response, a timeout or an interrupted run is therefore the same events, which PostHog deduplicates on UUID, event, timestamp and distinct id once it merges them; the facts HogQL panels count distinct UUIDs meanwhile. Without the key a UUID matches no row, user or other event, so it is no join key. Rows stamped within the last 10 minutes wait for the next run, so a transaction that commits late cannot fall behind the cursor. Overlapping runs block on the lock and each fact is sent once. Reward-dedupe semantics survive because the forwarder reads `reward_action` rows, never re-derives them.
- **Facts key:** the SecureString `/obsidion/<tier>/launch-campaign-facts/FACTS_UUID_KEY` in `eu-west-2`: 64 lowercase hex characters, used as text. `iac/scripts/seed-secrets.sh` generates it for staging and prod (`iac/secrets/manifest.json`); for dev, create it by hand if dev forwarding is turned on. The API and dedicated facts roles may read that parameter and decrypt it through SSM; a local run reads `FACTS_UUID_KEY` from its environment, and `pnpm secrets:push` drops the name from the campaign secret. Any other form of the value (uppercase, a trailing newline) is refused, because it would derive other UUIDs. The database holds no key: `posthog_facts_binding` (migration 0021) keeps a keyed check value that cannot recover it. The first live run binds the database to its key. Every run, dry or live, compares the key with the binding; a missing, unreadable, malformed or different key fails before any fact is sent and before any cursor, floor or binding changes. The API task reports `key: matched`, `key: bound` or `key: would bind`; the dedicated worker returns the same state as `keyBinding`.
  - *New database:* seed the parameter, deploy, run `--dry` (`would bind`), then live (`bound`). The hosted worker reports this as `keyBinding`.
  - *Backups and restores:* restore `posthog_facts_binding` with the facts cursors. The restored binding must match the SSM key. A database that has sent identified facts (a cursor with a floor) but has no binding fails every run. A new, empty database binds to its tier's key on its first run; its row ids are new random UUIDs, so it shares no fact UUID with the database it replaces.
  - *Rotation:* not supported. A changed parameter fails every run. A new key would give every fact sent after it a new UUID, so a resend of an earlier fact would not deduplicate; a deliberate change needs new floors at the current cursors before the new binding, which no command does today. A leaked key lets someone who also has a row id from the database find that row's events in PostHog; it reveals nothing else.
- **Reset and recovery:** facts forwarded before the UUIDs carried none, and nothing deduplicates against them. The first run of the identified forwarder records each existing cursor as its stream's floor (`floor_ts`, `floor_id`, migration 0021); a stream with no cursor then has an empty floor. `--reset` rewinds each stream to its floor, so it resends only identified facts, which deduplicate against their earlier copies; it never resends a fact first sent without a UUID. `--reset --include-legacy` also clears the floors and resends everything; use it only for a project that holds none of this database's earlier copies (a new project, or after those events were deleted), since it duplicates every legacy fact in any other project. Run either with `--dry` first. Until PostHog merges the copies of a resent fact, the Trends facts panels (Daily campaign signups by source; Campaign signups, running total; Signups by referral status; Referred signup ratio, weekly; Tags earned by route; Operator grants by lane; Verification split; Reward mix) count both; the HogQL facts panels count each UUID once. A legacy run that failed after an earlier stream's batch was accepted also sent facts past its cursor without UUIDs; the identified forwarder sends those again once, and that duplication cannot be undone from here.

## Rollout and verification

Ship in this order, so no producer sends a name or prop the export drops:

1. Deploy zkmoney-api with the new `FORWARDED_EVENTS` and `FORWARDED_PROPS` entries (`campaign_reserve_attempted`, `campaign_wallet_handoff`, `campaign_tag_switch_clicked`, `handoff_received`, `handoff_adopted`; `attempt`, `trigger`, `account`, `screen`, `transport`, `plain_reason`; the new `code` values), the hand-off diagnostics' projection, and migration `014_signup_forward_index.sql` (the hourly job's index; see its comment before deploying on a large `events` table).
2. Deploy the web wallet, which sends `handoff_received` and `handoff_adopted`.
3. Create the facts key parameter for the tier (see Facts key) and apply `iac/launch-campaign` so the API role may read it.
4. Deploy the campaign backend. The deploy updates the Lambda code, then runs migrations 0020 (tag-earned milestone and backfill) and 0021 (forwarder floors and key binding). Until 0021 runs, a facts run fails without moving a cursor; the next run after it recovers. Until 0020 runs, the entitlement sync skips the stamp and the backfill covers what it missed.
5. Run the forwarder once with `--dry` (`key: would bind`), then live. The first live run binds the key, adopts the existing cursors as floors and sends the `tag_earned` backfill.
6. Publish the campaign frontend.
7. Seed the dashboards: `pnpm posthog:seed --env staging --dry --prune`, read the plan, then `pnpm posthog:seed --env staging --prune` ([Metrics environments](./environments.md#dashboards)). The seeder matches insights by name, and renames a seeded insight in place, keeping its ID and placements, when the spec lists its old name in `formerNames`: Free-window share becomes Fee quote at reservation, Admits by lane becomes Operator grants by lane, and the renamed §7 panels keep their IDs. Queue → granted → launch, Earned entries seen and Reserve → granted → launch were replaced, not renamed: the plan reports them as orphans, and without `--prune` they stay published beside Tag screens seen, the hand-off panels and Entry routes per day.

In-app browser card (a later release): deploy zkmoney-api with `campaign_in_app_shown` and `campaign_in_app_exit` (`when`, `in_app`, `control`) and `via`, and confirm on staging that one of each card event, a `campaign_landing_view` and a `campaign_reserved` with `via` and `in_app` reach PostHog before the campaign front that sends them is published. The production tag deploys the API and the campaign in parallel, and an event or prop the running API does not list is stored in Postgres but never forwarded, with no replay. Then seed the three panels. The card's update line (a later release): deploy zkmoney-api listing `control=update_link` and roll it on staging before the campaign front that sends it, or the tap arrives as a `campaign_in_app_exit` without `control`; then reseed the three panels for their descriptions.

Laptop help card (a later release): deploy zkmoney-api with the three `campaign_phone_help_*` events (`sheet_open`, `sheet_route`, `os`, `control`, `close_answer`), `via=phone_link` and the `passkey_ceremony` prop `phone_reach` before the campaign front that sends them is published. On staging, confirm that one of each help event and a `campaign_landing_view` with `via=phone_link` reach PostHog, and that a stored `passkey_ceremony` row keeps `phone_reach` in its payload (campaign and signup passkey rows reach PostHog only with the hourly forward). Then seed the four campaign panels and the Passkeys panel.

Android failure telemetry (a later release): deploy zkmoney-api with the `passkey_ceremony` props `error_name` and `platform_authenticator` and roll it on staging before the fronts that send them merge. On staging, confirm a stored `passkey_ceremony` row keeps both in its payload and reaches PostHog with the hourly forward. Production ships the API and the fronts from one release tag, so the rows sent in the minutes between the fronts publishing and the API finishing its roll lose the two props, with no replay.

Extension class (a later release): deploy zkmoney-api with the `passkey_ceremony` prop `extension` and roll it on staging before the fronts that send it. Then, from a front built with the prop (the stack preview before the fronts roll, staging's fronts after), confirm a stored `passkey_ceremony` row keeps it in its payload and reaches PostHog with the hourly forward. Production ships the API and the fronts from one release tag, so the rows sent in the minutes between the fronts publishing and the API finishing its roll lose the prop, with no replay, and tabs still running an older front keep sending rows without it.

Live acceptance, once deployed (not verifiable from a checkout):

- In staging, press Continue and cancel the phone check, then reserve; confirm `campaign_reserve_attempted`, `campaign_reserve_failed · preflight_cancelled` and `campaign_reserved` arrive with `attempt`. Click each wallet CTA and a Sign in; confirm `campaign_wallet_handoff` with the expected `screen`, `trigger`, `account`, `kind`, `transport` and `plain_reason`, and nothing else. Click Pick a different tag on Tag Reserved; confirm one `campaign_tag_switch_clicked · tag_reserved` and no hand-off.
- After a staging hand-off from a fresh reservation, confirm the next closed hour carries one `handoff_received · accepted` and one `handoff_adopted · handoff`, both with `distinct_id` anonymous and no other props. After a reload of Tag Reserved, confirm the departure is `plain · no_material` and the wallet reports `receipt=plain`.
- Confirm the forwarder's first run reported `bound` and adopted the floors (a `--dry --reset` right after it counts only the facts that run forwarded), that `tag_earned` forwards, and that a later run reports `matched` and forwards nothing.
- Run `--reset` once and confirm one logical event per UUID in PostHog after its merge, and unchanged counts on the facts HogQL panels throughout.
- Open both campaign dashboards: change the date range and add a `source` filter; confirm every panel responds, the waitlist funnel's rates go empty rather than to zero, and the facts panels hide under a `platform` filter.
