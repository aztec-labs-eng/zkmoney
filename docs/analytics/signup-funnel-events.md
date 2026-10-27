---
title: Signup funnel events — channel, source and the acquisition steps
---

# Signup funnel events

The onboarding stream: what a new visitor's browser reports from its first page to an account or a login. These events are sent whatever the analytics consent answer, so they carry no identifier: no session id, no cookie, no user agent, no viewport. The API keeps each at the UTC hour and the hourly job sends it to PostHog under `distinct_id: "anonymous"` ([Dashboards](./dashboards.md#what-consent-lets-the-dashboards-see)). They count visits and steps, not people.

The wallet sends them with `fireOnboardingEvent` (`packages/web-wallet/src/lib/analytics.ts`). zkmoney-api's `ONBOARDING_EVENT_PROPS` (`packages/backend/zkmoney-api/src/routes/events.ts`) holds each event's closed props and drops anything else. The hourly forward reads them through a partial index that lists every event by name, so a new event needs a migration like `019_acquisition_forward_index.sql`.

## Channel and source

Every acquisition step carries two props, worked out once per page load before routing (`packages/web-wallet/src/lib/trafficSource.ts`):

- `channel`, the link the visit landed on: `paylink` (`/link`, `/p`), `ticket` (a payment link that offered to pay for the account), `request_link` (`/request`, `/r`), `pay_page` (`/pay/<tag>`), `invite` (`?invite=`), or `none`.
- `source`, where the visit came from: a known `utm_source` (`email`, `x-post`, `x-ads`, `search`, `telegram`, `discord`, `reddit`, `other`), any other `utm_source` as `other`, else the referrer's site (X and t.co as `x-post`, search engines as `search`, Telegram, Discord, Reddit, any other site as `other`), else `direct`. zk.money's own hosts never count as a referrer.

A visit that lands with a channel or a source saves both to `localStorage` (`webwallet.attribution`) with the time. A later visit in the same browser within one hour keeps each field it does not set itself, so a reload, a second tab or the reload after a passkey stays attributed. Only a visit with a channel or a source restarts the hour. A payment link marks the channel `ticket` when it offers the ticket. Only the two values and the time are stored; the URL and the referrer are not kept.

An invite link's code (`?invite=<code>`) is also kept, for an hour, under `webwallet.inbound-invite` (`packages/web-wallet/src/features/invite/inboundInvite.ts`). When the signup claims its tag, before anything registers, the wallet sends it to account-service's `POST /domain/invite/attribute`; account-service credits the inviter once the invitee's name registers. A refusal that will not change (unknown code, own code, already registered) drops it, and any other failure keeps it for the next claim. A tag invite (`?invite=@tag`) counts for `channel` only.

The hops in front of the wallet carry what the wallet needs:

- `paylink.zk.money` passes its query on, and when there is no `utm_source` it adds `ref=<referrer host>`, because the hop becomes the wallet's referrer.
- The edge redirects (`zk.money/p`, `/r`, `/pay/<tag>`, `<tag>.zk.money`, `invite.` and `launch.`) pass `utm_*` parameters on and drop everything else. The browser keeps the original referrer across a 302.

Share links with a `utm_source` from the list above to separate campaigns from organic posts.

## Events

| Event | When | Props |
| --- | --- | --- |
| `landing_viewed` | The first page a visitor with no account sees in a tab: signup, login, payment link, request link or pay page | `page` (`signup` \| `login` \| `paylink` \| `request_link` \| `pay_page`) |
| `onboarding_started` | The signup screen, once per tab, or a payment link's ticket offer | `entry` (`direct` \| `link` \| `ticket`) |
| `onboarding_create_attempted` | Each Create wallet click, and each ticket passkey request | `attempt` (`1` \| `2+`), `entry` |
| `onboarding_failed` | A signup step ended without its result | `step`, `code` |
| `onboarding_account_created` | The account exists | `mode` (`create` for a new passkey, `enter` for an existing one), `route`, `duration_ms` |
| `onboarding_completed` | The signup finished | `total_duration_ms`, `named` |
| `wallet_entered` | A finished signup entered the wallet, once per account | `entry` |
| `login_opened` | The login screen, once per tab | none |
| `login_succeeded` | A login on the login screen reached the wallet | `method` (`chooser`: the browser's passkey list; `pinned`: a typed tag or a remembered account) |
| `login_failed` | A login attempt failed or was refused | `method`, `code` |

Each event in this table also carries `channel` and `source`. The later signup steps (tag draws, name sheet, registration deposit, tag claim) and the tag-change events do not.

`entry` predates `channel`: `link` is a `/claim/<tag>` arrival, and `ticket` a golden-ticket signup. Use `channel` for link types.

## Reading the counts

- Count rows by `uuid`: the hourly send can repeat an hour.
- `landing_viewed` counts tabs, so a visitor who opens a link on a phone and then on a laptop counts twice.
- A ratio such as accounts per landing divides two counts in the same range. It is not the share of the same people who went on, and each step is dated to its own hour.
- At a landing a payment link reports `channel = paylink`. If it then offers the ticket, the later steps report `ticket`.
- A login inside the signup wizard with an existing passkey reports `onboarding_account_created` with `mode = enter`, not `login_succeeded`.
- Builds from before `channel` and `source` show as `unknown` on the [Acquisition dashboard](./dashboards.md#1e-acquisition).
