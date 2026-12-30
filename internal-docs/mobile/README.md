---
title: The mobile app
---

# The mobile app

The mobile app is an Expo app for iOS and Android that runs the web wallet's own code. The wallet's
logic is a web page with no interface: the sdk, front-core and a full PXE, as the browser wallet
runs them. The app loads that page into a web view that never shows, and draws its screens in React
Native from what the page reports.

## Why the wallet runs in a web view

The PXE needs WebAssembly to simulate circuits, to hash, sign and prove with bb.js, and to keep its
sqlite store. bb.js ships one WebAssembly build, which needs shared memory and worker threads. A web
view runs all of it unchanged, so the app takes a new Aztec version when the web wallet does, with
no native port of any Aztec package. That keeps the rule against copying `@aztec/*` logic. The app's
one native piece of Aztec is its prover, which is barretenberg itself at a pinned commit
([Proving](#proving)).

React Native's JavaScript engine, Hermes, cannot host the PXE. Its WebAssembly support is
[a preview](https://tmikov.blogspot.com/2026/02/webassembly-comes-to-hermes_01829874520.html) that
interprets a module and has no shared memory, so bb.js does not load. Hermes also has no worker
threads and no store the PXE can open. An iOS app's own process may not compile code at run time, so
any JavaScript engine inside it would interpret WebAssembly. A web view's process compiles it.

Two things would reopen the choice: Hermes shipping WebAssembly with shared memory in a React Native
release, or Aztec publishing bb.js and the ACVM for React Native. The app's screens reach the page
only through the bridge, so another host would change no screen.

The earlier native app took the other path. It replaced each WebAssembly package with a native one,
and every Aztec release meant porting them again. It was removed in
[#1941](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1941).

iOS runs a web view's content in a process of its own, and so does Android, so the PXE's memory does
not count against the app's.

## The packages

| Package                  | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk, front-core and wallet-features. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/mobile`        | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` holds its native code, in Swift for iOS and in Kotlin for Android ([the Android app](./android.md)): the web view's module and the links module ([Links](#links)). `modules/scroll-edge-effect` is a native view, in Swift for iOS 26 alone, that draws UIKit's scroll edge effect under the top bar. The design system's `TopBar` takes it, so it is a member of the app's pnpm root, which the design system lists as a peer. In `src`, `views` holds a folder per view with its copy, when it has one; `logic` holds a folder per module of code with no UI (the engine client, and the rules and formatting the views use) with its copy and tests. |
| `packages/design/mobile` | The app's design system, `@obsidion/mobile-ds`: its tokens and React Native components, over [design-core](../conventions/design-core.md). It sits with the other design packages, but it is a member of the app's pnpm root, so React Native stays out of the monorepo's install. The app's Metro compiles it and resolves its imports from the app.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `packages/mobile-prover` | The build of [the native prover](./native-prover.md). A workspace member with no dependencies, which writes one framework per Aztec major version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

The page is a second front at the top of the package chain, beside `web-wallet`, and nothing imports
it. It must not import `web-wallet`: code both fronts need moves down to the layer that owns it.

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the
native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It takes the
prover's built framework the same way, with `pnpm prover:sync`. At run time it imports two workspace
packages, both from source. Its design system imports design-core's dependency-free modules. The app
imports wallet-features files as `@obsidion/wallet-features/<path>`, through a `link:` dependency
that installs none of wallet-features' own dependencies, and Metro bundles their TypeScript through
the package's `source` condition. It takes only files that wallet-features' Hermes check compiles:
[a test](../../packages/mobile/test/walletFeatures.test.ts) fails on an import from `engine/`
(`flows/` once renamed), and on a file that carries a `hermes-check:` skip marker. So far it takes
only files whose imports stay inside wallet-features; a file that imports core or another package
needs Metro to watch that package first. The app's README has
[the steps to run it](../../packages/mobile/README.md#run-it-on-a-simulator).

## The bridge

The page and the app exchange JSON text, so neither side converts a value on the way.

- **State, from the page.** The page posts its whole `EngineState` each time it changes: whether the
  wallet is loading, ready or failed, which rollup it syncs and whether L1 confirmed it, where the
  PXE keeps its data, and whether the page can prove on several threads. Once an account signs in,
  the state adds its address, its name and its balance. The balance is whole base units as decimal
  text, because the amount can exceed what a JSON number holds. The way in reads it with the
  account, so it comes in the same state. While the page runs work that iOS would pause with the
  app, the state adds `busy` ([Leaving the app](#leaving-the-app)). The state also carries the
  phone's settings, `prefs`, such as whether the wallet hides balances. The page keeps them in its
  local storage (`src/platform/prefs.ts`), so they outlive a sign-out, which deletes the page's
  stores alone. The native module keeps the last state, for an app that starts listening after the
  page posted it.
- **Stores, from the page.** Once an account signs in, the app subscribes to one of the page's
  front-core **Stores** by name with `storeSubscribe`. The page posts `{ kind: "stores", body }`
  with the Store's value then, and again after each change, with the changes of one front-core batch
  in one message (`src/app/storeBridge.ts`). `BridgedStores`, in `src/protocol/stores.ts`, lists the
  Stores: `operations`, the **Session**'s user **Operations** with the fields the app reads,
  `paymentRun`, the running payment's steps that only the page sees
  ([Paying and requesting](#paying-and-requesting)), the account's `activity` and `contacts`, and
  `notifications`, the bell's entries, worded by wallet-features' `notificationText`, with the open
  requests the account's contacts sent it beside them (`src/app/notifications.ts`). The page posts a
  value only when it differs from the last it posted. A bigint crosses as front-core's
  `{ "$bigint": "…" }`, and a Store that empties crosses as `null`. The app reads a Store with its
  engine client's `store(name)`, and subscribes again when another account opens or a new page
  loads. The client follows `activity`, `contacts` and `notifications` for as long as it lives, and
  folds them into the account its `getState` returns, so the screens read them with the account. A
  subscribe that fails is asked again with the next state.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result:
  `blockNumber`, `signIn`, `signInAction`, which answers a sign-in that waits for the account's @tag
  ([Signing in](#signing-in)), `signOut`, `createPasskey`
  ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`,
  `send`, `createPaylink` and `createRequestLink` ([Paying and requesting](#paying-and-requesting)),
  the three that keep its contact book, `addContact`, `renameContact` and `removeContact`,
  `savePrefs`, which keeps the phone's settings, `sendReport`, which sends a failure the person
  reports, `reportPageLoss`, which reports a page the phone ended while the kept account opened,
  `reportPasskeyUnverified`, which counts a sign-in iOS refused for an unverified passkey domain,
  and `reportCrash`, which sends a screen of the app that crashed
  ([Usage data and error reports](#usage-data-and-error-reports)). `retryBoot` boots the wallet
  again at once after a failed boot ([A blocked app](#a-blocked-app)). `savePrefs` takes the web
  wallet's name for the same job: settings are no flow, so it does not follow the `<flow>Action`
  convention below. `storeSubscribe` and `storeUnsubscribe` keep the Stores above. `send` and
  `createPaylink` are the **Session**'s actions, which the store bridge finds by name, and each
  replies once its payment has ended. A request never rejects: the reply is `{ ok: true, value }` or
  `{ ok: false, failure }`, where `failure` holds a `WalletError` code. A page that cannot answer,
  because it has not started or loaded, gives `wallet.notReady` (`WalletEngineNotStarted`,
  `WalletEnginePageNotLoaded`). A page that took the request and went away before it replied,
  because iOS or Android ended its process or a new page replaced it, gives `wallet.lost`: what it
  ran may go on in the page that loads next, which restores a payment (`WalletEnginePageLost` in
  `EngineHost.swift` and `EngineHost.kt`). Apart from iOS refusing a sign-up's passkey
  (`passkey.unverified`), any other error of the native module is the app's own, with a `native.*`
  code for its cause, such as `native.refused` or `native.noWindow`, and `native.failed` for one it
  doesn't name (`REQUEST_FAILURES` in `src/logic/engineClient/engineClient.ts`).
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in
  passkey's signature over the transaction's hash, and the app decides whether to ask iOS
  ([Signing a payment](#signing-a-payment)).
- **The store key, from the app.** The page asks the app for the key its databases are encrypted
  with as it boots, and has the app forget it when the account signs out
  ([Where keys rest](#where-keys-rest)). The key crosses as hex.
- **The app's version, from the app.** The page posts `{ kind: "app" }`, and the app replies with
  JSON text, `{"platform":"ios","version":"1.2.0","build":"202611270950"}`: the version and build
  number Settings shows, with `android` as the platform on Android (`AppVersion.swift`,
  `AppVersion.kt`).
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to
  create a passkey, and to read its PRF once when the creation gave none
  ([Creating a passkey](#creating-a-passkey)).
- **The app's lifecycle, from the app.** Swift calls the page's `zkmEngine.lifecycle` when the app
  leaves or returns to the foreground, and when iOS ends the background time it held. As the app
  leaves, Swift also calls `zkmEngine.stay`, which keeps the page running while its work needs that
  time. The page tells Swift when its work that needs that time starts and ends
  ([Leaving the app](#leaving-the-app)).
- **Proofs, from the page.** An app built with the native prover installs a second handler, named
  for the prover's Aztec major: `zkmProverV6`. The page asks for the handler of its own Aztec
  version, sends it a transaction's steps and gets the proof back ([Proving](#proving)). Both cross
  as base64, because a web view's messages carry no bytes.

A failure from a request to the network that got no answer, because the phone is offline or the
network too slow, carries `unreachable` too (`src/app/reach.ts`), and a screen says so before it
words the code. A screen turns a failure's code into its own words. A passkey refusal is the
exception: passkey-web words its refusals itself, so the failure carries the refusal's name and
those words, and a screen shows them as they are. A failure's `detail` is debug text, and only a
development build shows it.

A failure that carries `report` is a fault the person can report, and the screen that words it
offers Report under those words, as the web wallet's error dialog does
(`src/views/ReportAction/ReportAction.tsx`). One tap sends it with `sendReport`, under the words the
screen showed, and the action then reads Report sent, or Couldn't send the report. A failure goes
once, by its `report` id, whichever screen shows it: a payment's failure shows on its sheet, then on
the payment notice (`src/logic/report/report.ts`). The demo answers `sendReport` itself and sends
nothing, so its Report reads Report sent.

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a
**Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, from 2 seconds
and doubling to 30, because a phone loses its network often, and `retryBoot` boots it again at once.
Once the boot checks pass and the stores open, the boot opens front-core's **Page** over the page's
own platform (`src/platform/mobilePlatform.ts`), and the **Page** builds the wallet. That platform
gives the web host's capabilities the page has, such as its stores, its pace and its links. Each
capability no flow of the page asks for, such as Google sign-in or an L1 wallet, refuses with
`invariant`. A sign-in opens the account's front-core **Session** over that **Page**
(`src/app/session.ts`), with the shared transfer scan, link sweep, deposit scan and claim, reorg,
operation and refuel **Tasks**. Front-core's withdrawal tracker and rescan run too, and
`src/app/withdrawalRecheck.ts` reads the account's withdrawals again every 5 minutes while the app
is in front and once each time it comes back, so a withdrawal made on another device shows without a
new sign-in. The **Session** keeps its records where the page kept the account's activity, and
Activity reads the **Session**'s feed (built from wallet-features' feed sources, wired as the web's
**Session** wires them) and its contacts. A sign-out closes the **Session** before it deletes the
data. In the app, `createEngineClient` turns the native module into a store that a screen reads with
`useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of
`src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `notifications.ts`,
`passkeyCreation.ts`, `lifecycle.ts`, `prefs.ts` and `withdraw.ts`. A new flow, such as a
withdrawal, adds a file named after it, so two flows never edit the same lines. `protocol.ts`
re-exports every file, and the app imports from it alone.

A flow crosses the bridge in two pieces:

- **One slice of state.** The flow's state is one serializable value in `EngineState`, or in its
  `account` when the flow belongs to the account, named after the flow, such as `withdraw`. The page
  computes it with a front-core **Selector** over its **Stores**, and the app draws it as it is. A
  screen reads where the flow stands from the slice, never from a reply.
- **Or its Stores.** A flow whose state front-core already keeps in a **Store**, such as a payment's
  **Operation**, adds that Store to `BridgedStores` instead of a slice, and the app reads it as the
  web wallet reads it. The page then keeps only what front-core does not, such as the passkey's
  step.
- **One request, `<flow>Action`.** Its params name the action, as `{ action: "confirm" }`, with that
  action's own fields beside it. Its reply holds only what the state can't carry, such as a
  paylink's address, and `null` otherwise.

An action that sends a transaction asks for the passkey's signature, and `signedRequests` in
`src/protocol/signing.ts` names it: `true` for a request whose every call signs, such as `send`, or
the action that signs, such as `withdrawAction: "confirm"`. The app sends those through
`requestSigned`, whose params type allows only that action. The build writes the same list beside
the page as `signing.json`, and the native module reads it (`SigningPolicy.swift`, and
`SigningPolicy.kt` on Android): it opens a signing window only for a request the list names, and for
an action request only when its params name that action, so the flow's other actions open none. A
new signed flow adds its entry to the list and changes no Swift or Kotlin.

The state carries the bridge's version, `protocol`. The app compares it with its own (`PROTOCOL` in
the app's `src/logic/engineClient/engineClient.ts`), and when they differ it blocks the app with a
screen that says the wallet didn't start, as for a page bundled from another build
([A blocked app](#a-blocked-app)). `ProtocolVersion` types both values, so raising it fails each
side's typecheck until that side is raised too. Raise it for a change that an app built before it
would misread, such as a removed or renamed field or request, or for a field that an app built after
it waits on. A new optional field that no app waits on doesn't need it. Version 2 added the
account's `payment`, which closes a send's sheet and lets a pay sheet ask for the next payment, so
an app of version 2 cannot run on a page that never posts it. Version 3's sign-in waits at
`needsTag` for a `signInAction` that an app of version 2 never sends. Version 4 drops the account's
`payment`: the app derives it from the `paymentRun` and `operations` Stores, which an app of version
3 never subscribes to.

## The web view

`modules/wallet-engine` owns one `WKWebView` for the life of the process. Reloading the app's
JavaScript makes a new native module, which takes over the same web view: a second page could not
open the PXE's data while the first holds it. The rules below are iOS's;
[the Android app](./android.md#the-web-view) says how each holds there.

- It keeps the page's data in a data store of its own, `WKWebsiteDataStore(forIdentifier:)`, which
  no other web view shares. The default store's tracking prevention could delete the page's data an
  hour after a tap in another web view, since the page itself is never tapped. Earlier builds kept
  the page's data in the clear in the default store, which no other web view uses, so the module
  deletes everything in it once, retrying at each launch until the delete completes.
- It serves the page from the app bundle at `zkm-engine://app/`, through a URL scheme handler. A
  page loaded from a file URL gets no response headers, and the page needs the cross-origin
  isolation headers to share memory between its proving threads. WebKit treats the scheme as a
  secure context, so the page has OPFS.
- It sits in the app's window, one point wide and almost transparent. WebKit suspends a web view
  that is in no window.
- It refuses every navigation away from its own origin, and hears messages only from the page's own
  main frame. WebKit gives a message handler to every frame.
- It asks for mobile content, so its user agent names an iPhone and bb.js applies its own iPhone
  memory settings. A desktop user agent gets a Mac's sizes, which exhaust a phone's memory
  ([why](../conventions/bb-ios-settings.md#why-it-exists)).
- Safari can inspect it only in a debug build. A debug build also writes the page's uncaught errors
  to the device log, marked `[wallet page]`, because a hidden web view has no console.
- When iOS kills the web view's process to free memory, the module tells the app the page has no
  state, and loads the page again. The PXE opens the data it saved.

The PXE's data is sqlite over OPFS, in the web view's own storage, named by the rollup the boot
checks settle on. Beside it, a second sqlite database named the same way holds what the web wallet
keeps on disk of each account: its transfers, links and deposits, how far each of their scans got,
and its contact book. A relaunch reads them back and scans only what is new, so a contact someone
deleted stays deleted. Both databases are encrypted with a key the app keeps on the phone
([Where keys rest](#where-keys-rest)). A web view without OPFS keeps both databases in memory, and
the state says so. Signing out deletes both.

On iOS, the app is built for iPhone only. iPadOS 27 runs it at a phone's width. iPhone Duo gives it
the whole of either display, and folded, or open in landscape, puts the status items and the tab bar
in a rail along the right edge. So every page stands `layout.pageSide` inside the safe area's left
and right insets, which count that rail, and on a window wider than a phone its content is a
centered column no wider than `layout.column` (`usePageSides` in the design system). The top bar and
the scanner stand at the same sides. The iPad's window controls still sit over the top bar's leading
corner, because the safe area doesn't count them.

## The boot checks

The page runs the web wallet's checks before it opens the PXE's data. The rules are shared code, so
one changes in one place. Each front builds its own L1 client and words its own refusals.

- **The profile's policy.** `assertProfilePolicy`, in `@obsidion/config-client`, refuses a profile
  with no Oxide deployment, a mainnet one that pins no deploy cut, and a dev or sandbox manifest on
  a durable network.
- **The rollup's identity.** The page reads the rollup's version and addresses from the profile's
  portal on L1, and asks the node for the same. `bootIdentity`, in front-core, judges the two reads:
  the node must agree with L1. When L1 gives no identity at all, the node's own answer stands in,
  because the node is always the build's own, and the state reports `identity` as `node`. The
  profile's rollup version must match too.
- **The pinned wallet.** The PXE's data is named after the rollup the check settled on, and the
  wallet takes that identity in place of the node's later answers.

A node or an L1 RPC that goes silent holds the boot for about 30 seconds. The node's read has that
deadline in front-core, and the page's L1 client tries each of its two requests twice, for 7.5
seconds each. The L1 read has no deadline of its own: an RPC that answers and then stalls, or that
asks the page to wait before a retry, holds the boot for longer.

A node, L1 RPC or profile that disagrees with L1 fails the boot with `config.invalid`. The L1 RPC is
the profile's, or `VITE_L1_RPC_URL` when the build sets it.

The page leaves out what the web wallet does for cases the app does not have: a node or RPC the user
set in Settings, a profile baked into the build for when the config service is down, and the zkJWT
key comparison.

## Signing in

`signIn` takes a passkey's answer and opens the account it finds. Whoever asks the passkey picks the
challenge and the wallet's two PRF salts, never the page. An account accepts a passkey's signature
over a transaction's hash whatever domain it names, so a page that chose the challenge could have
the passkey sign a payment.

The app asks in Swift (`modules/wallet-engine/ios/PasskeyPrompt.swift`). It picks a random
challenge, asks iOS for a passkey of the build's domain with both salts, and hands the answer to the
page's `signIn` itself, so the PRF outputs never enter the app's JavaScript. A release build refuses
a `signIn` request that comes from that JavaScript.

The app may ask before the page has loaded, as a launch that greets the remembered account can. The
native module holds the passkey's answer until the page posts its first state, for up to 120
seconds, after which the app's client gives `wallet.notReady`, and the app says the wallet didn't
start ([A blocked app](#a-blocked-app)). The page then holds the answer until its wallet has booted.
While a sign-in runs, the state carries `signIn`: its `step`, which is `waiting` for the boot,
`finding` the account, `needsTag` while the person gives the account's @tag, `clearing` another
account's data from the PXE or `opening` the account, and `since`, when that step began. It is gone
once the account opens, which `account.openedAt` dates, or once the sign-in fails. The app's `wayIn`
(`src/logic/wayIn/wayIn.ts`) reads both, with the app's own sign-in, as one model of the way in,
from the launch to the first balance.

The phone remembers the accounts used on it, the last used first, each by its @tag and the
credential id of the passkey that last logged in to it, so a launch can offer them before any
passkey. The native module writes the list once the page accepts a sign-in or a sign-up, so the
app's JavaScript never chooses which account comes first: iOS keeps it in `UserDefaults` under
`money.zk.wallet.remembered-accounts`, and Android in the app's `SharedPreferences` under
`remembered-accounts` (`RememberedAccount.swift`, `RememberedAccount.kt`). An account with a tag
goes first and replaces any entry with the same tag or passkey, an account with none empties the
list, and a refused sign-in leaves it. Each entry also keeps every passkey of the account, as
`passkeys` (`{ credentialId, backup?, manager?, securityKey? }`), so the way in can offer a passkey
other than the last used. The reply to a passkey's sign-in or to a Face ID reopen names them: while
the account opens, the page reads the keys Ethereum lists under its @tag and names each one whose id
it can read, the sign-up passkey and each backup the web wallet added, and leaves out a phone key,
whose id starts with the bytes `zkpk`, since it signs payments only (`listedPasskeys` in the page's
`src/app/signIn.ts`). The reply waits at most 2 seconds more for that read once the account has
opened. Each passkey may also carry `manager`, the passkey manager it is saved in, such as
1Password, Apple Passwords or a YubiKey model, named by passkey-web's `providerNameFor` from the
AAGUID its creation reported. For a passkey a browser made, the page takes the AAGUID from the
account record that browser posted to the Noticeboard, sealed under the master key, which it reads
beside the keys and waits for until the account has opened and a second more (`recordUnder`,
`byOpening`). The record also marks a passkey made on a security key as `securityKey`, which names a
key whose AAGUID Chrome hides. iCloud Keychain can report an AAGUID of zeros to an app on iOS
(`ZERO_AAGUID` in core), and a passkey it made then has no name. A sign-up's reply names its one
passkey with the AAGUID of its own creation. The page also keeps what that creation reported, its
AAGUID, whether it was a security key and whether it can sync, and the account's registration writes
those into the record it posts, as a browser's does, so another phone learns where that passkey
lives too (`signUpPasskeys` in `src/platform/mobilePlatform.ts`). A page that reloads, or boots its
wallet again, before the registration posts has forgotten them, and its record says nothing of the
passkey. Neither iOS nor Android names the manager that answered a log-in. A reply without them, as
one whose read failed, keeps the ones the phone knew, a passkey the reply names without saying where
it lives keeps what the phone knew of it, and an entry an earlier build wrote has none until its
next log-in. The app reads the account's passkeys with the last used first (`accountPasskeys` in
`src/logic/signIn/signIn.ts`), and finds the account a passkey belongs to among all of them
(`rememberedWith`). A sign-up's account is marked `registering` until the app sees the page open it
with its @tag registered and its balance read, and tells the module (`rememberRegistered`,
`registeredTag` in `src/logic/signIn/signIn.ts`). Until then only this phone's data opens it, so the
way in offers it alone, as Welcome back. An account whose registration stopped keeps the mark, since
its @tag never registered. A build before the list kept one account under `remembered-account`; the
first read takes it as the list's only entry, marked `registering` until it opens, and the next
write deletes the old key. A sign-out keeps the account in the list, except an account whose @tag
never registered: the sign-out loses it, so the app forgets it too (`lostByLogOut` in
`src/logic/signOut/signOut.ts`). The welcome lists the accounts by @tag alone, and its Remove
deletes an entry. Removing the last account used also signs out on the page, which deletes that
account's data and reloads. Until the page answers, the welcome takes no tap, so nothing signs in
while the data goes. With one account to offer, the welcome is Welcome back with Log in as @tag
instead of a list of one, and its one link, Use another account, gives way to the first run's Log
in, which offers any passkey, and Create an account; its back button, or Android's, goes back to
Welcome back. A new account's Welcome back offers Use another passkey instead. The app reads the
list at once, on its first frame. Tapping an account, Log in as @tag, No wallet's Log in as @tag,
and a link sheet's Log in ask for the account's passkey alone when it has one. An account with
several lists them first, in its own sheet over the welcome (`PasskeyChoiceSheet`), or in a link's
sheet in Log in's place (`PasskeyChoices`), from `passkeyChoices` in
`src/logic/passkeyChoice/passkeyChoice.ts`: each by its role, Sign-up passkey or Backup passkey,
numbered when there are several backups, the last used first and marked Last used, and under each
the passkey manager the page named for it (`manager`), else Security key under one the record marks
(`securityKey`) or the phone saw on a key (`securityKeyPasskeys`). With the multi-passkey flow, an
account whose phone key can log in on this phone lists it last, as Phone key over This iPhone · Face
ID, and opens that list even beside a single passkey, which is then not marked Last used
([The phone key](#the-phone-key)). The one the person picks is asked for alone. The launch's early
ask and a Face ID check that falls back to the passkey ask for the last used alone. Use another
passkey passes none, so the sheet offers every passkey of the domain, another device's included.
Android says when it has no passkey of the domain to offer, and the client words that
`passkey.none`. iOS has no such answer, since it offers another device's passkey instead. On a phone
with no screen lock or passcode, the app opens no sheet at all: the sign-in throws
`WalletEngineNoScreenLock`, which the client words `passkey.noScreenLock`, as a sign-up ends
([Creating a passkey](#creating-a-passkey)).

From iOS 26.5 on, the sheet also offers a security key, such as a YubiKey, under its other options:
`PasskeyPrompt.swift` adds a security key's request to the same `ASAuthorizationController` at a
sign-up, and at a sign-in that names no passkey. iOS 26.4 gave a key's PRF output still encrypted
(WebKit bug 311099), a value no other device reproduces, so an account made with it would open on
that iPhone alone, and earlier iOS gives none. The phone keeps the id of each passkey it saw on a
key, one this phone created there or one that answered a sign-in from there, in `UserDefaults` under
`money.zk.wallet.security-key-passkeys` (`SecurityKeyPasskeys.swift`). A sign-in that names such a
passkey, as a remembered account's does, and each payment ask a key alone for it, since iOS finds
none on the phone. A sign-in that names another passkey asks the phone for it, and from iOS 26.5 on
also a key in the same sheet when it is no remembered account's last used, as the log-in sheet's
other rows may be, since it may be on a key this phone has never seen. Android offers a key through
Credential Manager ([the Android app](./android.md#signing-in)).

The domain and the salts come from `passkey.json`, which the page's build writes beside the page:
the domain from the web wallet's `VITE_PASSKEY_ENVIRONMENT`, and the salts from passkey-web's
`prfSalts`. The app reads the file from its bundle, so Swift holds no copy of a salt.
`pnpm engine:sync` refuses a page built for a domain that `app.config.ts` does not name.

iOS shows its passkey sheet only for a domain whose `apple-app-site-association` file lists the
app's ID under `webcredentials`, and that the app's entitlement names. That file gives the app full
passkey authority over every account on the domain, as the related-origins file does for a web
origin. Each build of the app names one domain (`APP_VARIANT` in `app.config.ts`): the staging
build, `money.zk.mobile.staging`, names `dev.zk.money`, the dev web wallet's, so it shares accounts
with `wallet.dev.zk.money`, and the production build, `money.zk.mobile`, names `auth.zk.money`. Each
domain's file lists its build. `auth.zk.money`'s still lists the prototype build,
`money.zk.mobile-proto`, until no test phone runs it. The sandbox's passkeys live under `localhost`,
which no app can be associated with. Android reads another file, the domain's Digital Asset Links
([the Android app](./android.md#signing-in)).

iOS checks that association when the app is installed or updated, and keeps what it found. Until it
has verified the domain, every passkey request fails at once, before any sheet, with
`ASAuthorizationError.failed` and the words "Unable to verify webcredentials association", which ask
to try again in a few seconds. Most phones verify within seconds. On a tester's iPhone it took a few
hours after install, and Airplane Mode, a restart and a reinstall did not speed it up, while Safari
on the same phone signed in with the same passkey. Other apps report phones that keep the failure
until their network settings are reset. So `PasskeyPrompt.swift` asks once more with a new request,
3 seconds later and only while the app is in front, when a request fails with those words within 2
seconds, too soon for anyone to have seen a sheet (`PasskeyRetry.swift`). When the second ask fails
the same way, it throws `WalletEnginePasskeyUnverified`, with iOS's words as its cause. A sign-in
gets that code, and a sign-up's `requestCreating` and a backup passkey's `requestBackupPasskey`
throw it in place of the page's reply, which names no cause the app can read. The client words it
`passkey.unverified`, and the app says that the iPhone hasn't confirmed zk.money can use the passkey
yet, and to try again later. It is no fault of the app, so it carries no report id and the app
offers no Report. The page counts it instead. A sign-up's creation gets the refusal `unverified` in
place of a passkey, and the page sends `onboarding_failed` with the code `passkey_unverified`. The
app hands a sign-in's refusal to the page's `reportPasskeyUnverified` once the page has posted a
state, and the page sends `login_failed` with that code. Each also goes to zk.money's error reports
once the person agreed to analytics. A payment's signature, a sign-up's PRF read and a backup's
creation and read, on a security key too, ask once more the same way, and the page gets the second
failure, with iOS's words, as it gets any other.

The page runs the web wallet's rule for a device that has never held the account
(`src/app/signIn.ts`). The rules are passkey-web's and front-core's, and the page orders them:

1. Each PRF slot gives a candidate master key, behind passkey-web's gates on the answer.
2. The signature recovers to two possible public keys. The account a candidate predicts on Ethereum
   lists the keys installed on it. That list picks the passkey's key and gives the account's whole
   key set.
3. front-core's `signIn`, which the web wallet's sign-in runs too, picks the candidate the
   Registry's record names under that set. The account's name is the one the passkey carries, when
   it hashes to the name that record registered.

The record holds only the name's hash, so a passkey that carries no name hashing to it leaves the
page unable to name the account. The web wallet wrote 32 random bytes as a passkey's handle until
2026-09-27, so the passkeys of accounts made before then on v5 and moved to v6 carry no name, and a
passkey made under a name the account did not register carries another one. The sign-in then waits
at `needsTag` for `signInAction`. Its `confirmTag` gives the tag the person typed: the page checks
it against the record's hash, sets the state's `wrongTag` when it is not the account's, and opens
the account under it when it is. Its `cancel` ends the sign-in with `aborted`. The account opens
only once it has its name, because Receive's request link and a send's sender name carry it: a send
with none reaches the payee as Unknown sender, because the payee's wallet names a sender it holds no
contact for only by the note's sender tag, and the record cannot turn an address back into a name.
The page asks before it deletes another account's data, so a cancel there deletes nothing. The app
asks on its own sheet, and answers by itself with the remembered tag when it asked for the
remembered account's passkey (`rememberedTag`, in `src/logic/signIn/signIn.ts`), so a person types
the tag once and the phone remembers it.

A backup passkey's PRF derives no account: it opens an envelope that holds the master key, so step 2
finds nothing for it. The page then reads the keys L1 lists for the tag the passkey's handle carries
(wallet-features' `lookupPasskeyByTag`). When the key that answered holds an envelope, its PRF opens
the master key (front-core's `openMasterKey`). Step 3 then runs with that one candidate under the
listed key set. An envelope that does not open ends the sign-in with `account.unlockFailed`. A
backup whose handle names no tag the account holds finds no account. An account registered only on a
retired rollup finds no account. A refusal is passkey-web's own error, such as
`NoWalletForPasskeyError`, worded for an iPhone. After a backup's sign-in, the **Session**'s record
of the account names the passkey a backup (`isMskRoot: false`), as the web wallet's record does, so
the root stays the account's other key. The kept account carries the mark, so a launch that opens
the account without the passkey records it as a backup too
([Opening without the passkey](#opening-without-the-passkey)).

A new account has no Registry record until its first deposit registers its @tag, so step 2 finds no
installed key. The page then accepts an account its PXE already lists. Of the two keys the signature
recovers to and the two candidates, it takes the one whose address the PXE holds, through
front-core's `signIn` with that list as its only anchor, and only while no Registry record names an
account for it. The account's name is the one the passkey carries. The only nameless account a phone
holds is one its own sign-up made, and that sign-up named the passkey with the tag it drew. So a
phone that keeps no Face ID copy, because Face ID is off or a new face or finger cost it, opens such
an account with its passkey. A phone that holds none of its data, after a reinstall or on another
phone, still finds no account until the tag registers.

The page then registers the account in the PXE. Its signer asks the app
([Signing a payment](#signing-a-payment)). A PXE holds one account. When it lists another account,
from a sign-in on an earlier launch, the page has the app forget the store key, deletes its data and
boots the wallet again under a new key before it registers this one. The PXE lists an account once
its registration finished. A page killed halfway through one leaves that account's keys unlisted,
which this check cannot see: the PXE has no call that lists the keys it holds.

The master key stays in the page's memory. Unless the person turned off Face ID in Settings, the
page also hands it to the app, which keeps it on the phone so the next launch opens the account with
Face ID, Touch ID or a fingerprint instead of the passkey
([Opening without the passkey](#opening-without-the-passkey)). A reload signs the account out,
though the PXE and the wallet database keep their data until the same account opens again or another
replaces it. `signOut` stops the PXE, has the app forget the kept key and the store key, deletes
everything the page keeps on disk, every rollup's store included, and reloads the page. It needs no
booted wallet. It reloads even when the delete fails, and its reply says whether the data stayed
readable.

## Opening without the passkey

Once a passkey signs in, the page hands the app what opens the account again: its master key, its
address, its keys, its @tag, the credential ID of the passkey that signed in, whether that passkey
is a backup, and whether the phone key logged in (`KeptAccount` in `src/protocol/account.ts`). It
posts the record to Swift or Kotlin, as it asks for the store key, so the app's JavaScript never
holds it. Keeping it asks the person nothing. At the next launch, and on a page that iOS or Android
replaced, the app asks the module's `openKeptAccount`. The module waits for the app to be in front,
shows the phone's own Face ID, Touch ID or fingerprint sheet, with no sheet of the app's and no tap,
and hands the record it opens straight to the page's `reopen`. A release build refuses a `reopen`
request from the app's JavaScript. A return from the background, while the page still holds the
account, asks for nothing.

The page derives the account's address from the kept key and the kept keys, and refuses a record
that derives another address or that it cannot read. It deletes a refused record, so the app falls
back to the passkey sheet, as for a phone that keeps none. It keeps a record whose `reopen` failed
another way, such as a manifest that did not load, for the next launch. A kept account opens without
reading the chain: the state's `signIn` goes from `waiting` to `opening` and carries `kept`, so the
app's notice says nothing of a passkey. The module then lets the kept passkey sign the account's
payments, so every send and paylink still asks for it ([Signing a payment](#signing-a-payment)).

- **iOS** keeps the record as a Keychain item of this phone alone (`KeptAccount.swift`,
  `KeychainVault.swift`). Its access control is `WhenPasscodeSetThisDeviceOnly` with
  `.biometryCurrentSet`: only a face or finger enrolled when it was kept opens it, iOS makes it
  unreadable when one is added or removed, deletes it with the passcode, and wraps it in every
  backup with the phone's own key. The module runs the Face ID check with `LAContext` ("Open your
  wallet", with "Use passkey" as its fallback) and reads the item with the checked context, so iOS
  asks once. `NSFaceIDUsageDescription` in `app.config.ts` is the line under iOS's question the
  first time the app asks. The Keychain keeps an item when the app is deleted, so a flag in
  `UserDefaults`, which the deletion takes with it, marks an item this install wrote. The module
  deletes an item without the flag at the next launch, so a reinstall asks for the passkey. It
  deletes the `v1` item of builds that kept the record without a check.
- **Android** seals the record so only a check of a strong fingerprint or face opens it, each time,
  through `BiometricPrompt` ([the Android app](./android.md#where-keys-rest)).
- **What the person sees.** A closed check, or one that didn't match, leaves Welcome back with
  Unlock with Face ID beside Log in as @tag, and the record stays. "Use passkey" asks for the
  passkey at once. A record the phone no longer opens, after a face or finger was added or removed,
  is deleted, and Welcome back says to log in with the passkey once to unlock with Face ID again. A
  phone with no Face ID, Touch ID or fingerprint set up, one that refused the app Face ID, and one
  locked out after too many failed tries keep no record: each launch asks for the passkey. The words
  name Touch ID on a Touch ID iPhone and "fingerprint or face" on Android.
- **What deletes it.** A sign-out has the app forget the record before the page deletes its data,
  and the sign-out reports a failure when the record stayed. Removing the last account used from the
  welcome, turning off Settings' Unlock with Face ID, and a record the page refuses each delete it
  too. While Unlock with Face ID is off, the page refuses a record the phone failed to delete, and
  deletes it again. On Android the vault deletes the Keystore pair before the file, so no
  fingerprint or face check opens a file left behind. A sign-in to another account replaces it.

The app's way in waits for the kept account's turn before it asks any passkey (`keptDue` in
`src/logic/signIn/signIn.ts`): once on each page, and never after a sign-out. A cold start opens the
wallet only for the owner's face or finger, so a phone picked up unlocked opens nothing while the
app is closed. Every send and paylink still asks for the passkey, so paying right after a cold start
takes two checks.

A page that iOS or Android ends while the kept account opens comes back holding no account, and the
kept account's turn comes again. When the page runs out of memory on the account's first sync, it
ends the same way each time, so asking again by itself would only loop Face ID. The app counts a
page lost within two minutes of Face ID opening the account (`afterPost` in
`src/logic/signIn/signIn.ts`), and a page that lives past them clears the count, as does a sign-out.
After two in a row it stops asking by itself: Welcome back says "Your wallet failed to sync twice.
Please try again.", with Try again, which asks Face ID once more, above Log in as @tag. It also has
the page send `reportPageLoss`.

## The balance

A PXE that never held the account reads a balance of zero until it has three things. A sign-in
stores the first (`src/app/account.ts`), and the **Session** sets up the other two
(`src/app/session.ts`):

- the token's immutables, read from its L1 portal and checked against the ones its bridge publishes
  (`portalTokenImmutables`, in front-core);
- the senders the account's notes are tagged by (front-core's `openSipaDiscovery`), which the
  **Session** starts registering as it opens;
- the account's swept deposits, which the PXE stores again from Ethereum. Storing one is a
  simulation and sends nothing.

The **Session** runs the web's deposit **Tasks** (wallet-features' `sipaPipeline`). The scan finds
the account's deposits on Ethereum, and the claim stores each swept one. As on the web, both keep
running every 12 seconds while the page is hidden. The shared transfer scan reads the balance with
each PXE sync. It stores the figure in the **Session**'s balance store, so a relaunch shows the last
figure at once.

The state's balance says `complete: true` only after the claim replayed every deposit with nothing
failing, while no swept deposit waits on L2, and for a figure read after the claim's last balance
read. A deposit swept after that is not counted until the next scan finds it. A balance above $0
waits a minute at most for that replay (front-core's `DEPOSITS_WAIT_MS`), so a deposit scan that
keeps failing cannot hold it. A $0 waits for the replay itself, since the account's money may be in
a deposit still to be read: until then the balance says `rebuilding`, and the app draws it as
loading (`src/app/depositsReplay.ts`). An account the sign-up on this page made has no past deposit,
so its $0 shows at once. A scan or a claim that failed runs again at once when the app reopens,
instead of waiting out its saved backoff (`dropSavedWait`).

The page announces its deposit addresses. The relayer moves only what is paid to an address a
transaction of the account told it of, and only the coins that transaction named. The **Session**
runs front-core's broadcast **Task** (`sipaBroadcasts`), which sends each announcement the account
owes, one at a time, and tries a failed one again after a backoff. If someone pays an address the
page already claimed, its Activity row goes back to pending until the page announces the address
again.

Add money shows an address only once its announcement landed, that is, once the node says a block
holds it, whether the address is new, shown again or the sign-up's (`announced`, in
`src/app/announcedAddress.ts`). The page asks the node each second once the announcement is sent.
The **Task** hears it later, once the wallet's private data has caught up with the chain, which took
19 seconds on Théo's iPhone on 2026-12-29. Nothing Add money shows needs that data, and the next
payment or announcement waits for it by itself. The exception is a sign-up's address that nobody
announced for two days: the app has no fee or minimum to show with it until the **Task** records the
announcement, so that one waits for the **Task**. It shows an address again only when its
announcement named every coin the relayer moves now, and otherwise makes a new one. While the person
waits, Add money says it is creating their address. Only what happens with the app open can end that
wait in an error: a second attempt that fails, as the first is tried again after 5 seconds, an
attempt the page has to put off, or an announcement that stands at one step (its turn, its proof or
its landing) for two minutes. The exception is an address that no longer needs announcing, such as a
sign-up's that moved, which ends the wait in an error at any time. The person may leave for an
exchange meanwhile, so time away doesn't count, nor does an attempt the app left during, which the
phone may have cut. The page runs that one again as soon as the app is back, and counts failures
from there. Each attempt first asks the chain whether an earlier one landed. If an earlier one is
still on its way when the next is made, both spend the same subscription, so the chain takes only
one of the two. An announcement put off until the account's @tag registers shows a note saying so
instead of the error. Both offer Try again, which announces the same address.

An investing asset, such as ETH, is read as Savings' shares are. The balance lookup adds its token
to the scan (`src/app/savings.ts`), and the `invest` Store shows its units, their worth and its
price, as the web's Invest page reads them (`src/app/invest.ts`). `investChart` and `investMarket`
read an asset's chart and market figures. `quoteInvestWithdrawal` prices a withdrawal of an asset as
ETH, and the `investWithdraw` payment sends it, as the web's Invest withdraw sheet does
(`src/app/investWithdraw.ts`). After a restart, the page tells a restored Invest withdrawal from a
dollar one by its record's unwrap, so Try again never pays its ETH figure in dollars. Activity keeps
a deposit of an investing asset out of the dollar balance, as the web's feed does. A deposit or
withdrawal of an investing asset reads in the asset's units, such as ETH, in its Activity row and
its bell entry. The account derives the units with `selectAssetUnits` (`src/app/account.ts`). The
page reads prices and market figures through the wallet proxy's `/svc/prices` and `/svc/market`
routes, which the EAS workflow names (`VITE_PRICES_URL`, `VITE_MARKET_URL`). A build that names none
shows no price. A price read with no answer in 10 seconds counts as failed (`fetchWithin`). Prices
wait for the assets' own read, so a price is failed only once it was asked for (`onceRead`). While a
held asset has no price, or the assets didn't load, no total is loading: Investments' head and its
row on Accounts say so, and Total value settles at what the other accounts hold. The proxy names the
app's origins only in its answers on the usage and predicate routes, so the app reads no price until
it names them on these routes too.

## Paying and requesting

A signed-in account can send to a name, send to an Ethereum address, make a paylink and make a
request link (`src/app/payments.ts`). A send, a withdrawal and a paylink run the web wallet's flows
in the account's **Session**, and each records an **Operation**.

- **A send to a name.** The page reads the name's account from the registry on Ethereum with
  front-core's `resolveTagViaRegistry` when the user types the name. A name whose account is still
  on a retired rollup comes back as `notUpgraded`, and a send to it fails with
  `contact.notUpgraded`, since the payment would not reach it. The send runs wallet-features'
  `sendToContact`, which reads the registry again, records the send as an **Operation** and pays
  through the ClaimFPC's registered rail. The payment carries both names and the note, as the web
  wallet's does.
- **A paylink.** The page runs wallet-features' `createSponsoredLink`, which puts the amount in a
  direct link's escrow, files the link in the **Session**'s `paylinks` and pays through the
  ClaimFPC's registered rail. The link can be claimed for 30 days, after the web wallet's grace
  period, and it names the account as its sender. As on the web wallet, it carries a voucher
  whenever the account's ClaimFPC allowance covers one (`voucherAvailable`), so someone with no
  account can claim it. The reply holds the link's share address, the web wallet's, once the
  **Operation** holds the deposit's hash.
- **A withdrawal.** Send to a wallet address pays an Ethereum address in DAI, USDC or USDT.
  `quoteWithdrawal` checks the address's checksum, and reads the fee, whether an earlier withdrawal
  went to the address, and the coins the address takes (`src/app/withdraw.ts`). The coins are
  wallet-features' `withdrawalReceiveAssets` less ETH: USDC and USDT only where the deployment swaps
  mainnet DAI, else DAI alone. An ether.fi Cash address gets USDC and USDT alone, since ether.fi
  credits nothing else, and none where the deployment swaps nothing, so the sheet can't send to it.
  As on the web, an address is a Cash address when the contact book saves it as one, else when
  ether.fi's factory knows it as one, on Ethereum or Optimism, within 5 seconds, read through the
  page's `etherfiVerdicts` as the web's page reads it. A factory read that fails or runs late counts
  as no. The pay sheet shows the first coin under the amount in a coin picker
  (`src/views/CoinPicker`), whose Change lists the others. Under it, the sheet shows the Fast and
  Standard exit speeds side by side as mobile-ds `ChoiceCard`s (`src/views/SpeedPicker`). The
  `fasterOffer` Store polls front-core's `fasterOffers` every 30 seconds while the withdrawal form
  is shown. The sheet picks Fast while an offer stands, as the web does. On Ethereum the tip is part
  of the fee, so the sheet never refuses Fast there. The sheet takes no amount at or below the total
  fee, which is the base fee plus any fast prover tip. For USDC or USDT, or with ETH for gas,
  `quoteWithdrawalArrival` prices what arrives at that `proverTip` through the page's `swapQuotes`,
  front-core's swap simulations as the web's page keeps them, read again 30 seconds after each
  answer until the withdrawal is sent, and the sheet confirms only once it has a price. The reply
  names that withdrawal's whole `fee`, which the sheet shows: a swapped release on the
  `MultiStepExecutor` pays its relayer a tip priced from Ethereum's gas, while a DAI one with no ETH
  for gas pays the flat tip `quoteWithdrawal` counts. `withdraw` runs wallet-features'
  `submitSponsoredWithdrawal`, the web wallet's direct route, burning the amount with the chosen
  `proverTip` through the ClaimFPC with one passkey signature. The **Session**'s withdrawal tracker
  follows the burn to its release on Ethereum, which Oxide's relayer sends, and its rescan rebuilds
  the records on a fresh device. Before the burn, the page screens the address with Predicate, under
  the web wallet's `VITE_PREDICATE_*` settings. A mainnet page without them refuses the withdrawal.
  The release builds send the check through the wallet's `/svc/predicate` proxy, which holds the
  Predicate key and names the app's origins, so the page sends its JSON as `text/plain` and needs no
  preflight. `withdraw` refuses, before the burn, a coin the address isn't offered, such as DAI to a
  saved Cash address. For USDC or USDT, it commits to the page's quote for that amount and
  `proverTip`: the one the sheet showed while it is under 30 seconds old, else a new one. The swap
  on release commits to a minimum 0.5% under it. This route never pays the amount out in ETH; a
  withdrawal from Investments does. To a plain Ethereum address, on a deployment that swaps mainnet
  DAI, the quote's `gas` says whether the address holds ETH. When it holds none, the sheet's button
  is Continue, and its second step asks about adding $1 to $15 of ETH for gas
  (`src/views/GasQuestion`). It starts at $5, then $1, then None, as the balance and the limit
  allow, and offers None alone when nothing else fits. An address that holds ETH, a contract, an
  ether.fi Cash address, another chain and a failed read are not asked. The ETH picked burns on top
  of the amount, in the same transaction, and `submitFreshAddressWithdrawal` lands it as ETH. The
  amount and the share together stay within the balance and the $5,000 limit. The page's payment and
  the queued one hold the total in `amount` and the share in `gas`, so Try again on the payment
  notice reopens the sheet with the two apart. An Activity row holds the total alone, so its Try
  again opens with None picked. The address card says Fresh address only for an address with no ETH
  and no sent transactions that the account never paid, on every network, whether or not it offers
  ETH.
- **A withdrawal to another chain.** Send to a wallet address also offers the Across chains of the
  profile's features document, which `withdrawNetworks` lists with each coin that lands there, under
  the name the chain gives it, such as USDT0, and USDC first as the default. A profile without
  Across offers Ethereum alone, as does a deployment whose manifest has no `recoveryEscrowFactory`,
  since a refund would then have no private address. The person picks the chain and the coin where
  they enter the amount, and `coin` on `quoteWithdrawal` and `withdraw` names the coin. A coin the
  chain does not land is refused. For such a chain, `quoteWithdrawal` prices the typed amount and
  coin with wallet-features' Across quote at the chosen `proverTip`, and names the least amount the
  bridge takes. The tip comes out of the burn before the escrow, so that quote's fee and least
  amount count it, and the sheet prices nothing until the speed offer is read. The quote also names
  `ownFee`, the withdrawal's own fee and relayer tip. The sheet refuses Fast unless the amount
  exceeds `ownFee` plus the tip, by wallet-features' `coversFastTip`, the rule the web's withdrawal
  uses. Both read wallet-features' bridge-out **Queries**, as the web's do. `withdraw` prices the
  ask again, refuses with `withdraw.bridgeRepriced` when it lands more than 1% under the one the
  person reviewed, and runs wallet-features' `submitBridgeOut` with the `proverTip`. After that
  refusal the pay sheet reads the quote again, so the next confirm carries the new price. The
  **Session**'s tracker follows the release through its bridge, as on the web. Across refunds a
  withdrawal it can't fill to an escrow used once, which never names the account. Such a withdrawal
  shows Needs recovery, and the app cannot recover it: the web wallet, signed in to the same
  account, does. A withdrawal to another chain never saves the address as one of the account's
  wallets. A failed withdrawal to another chain offers no Try again, because the pay sheet could not
  show its network again.
- **A move between the wallet and Savings.** `quoteSavingsMove` composes the move as the web's move
  sheet does (`src/app/savingsMove.ts`): wallet-features' `savingsMoveDirection`, front-core's
  `moveLine`, wallet-features' `savingsMoveDraft`, the shared price request (`movePrice`) and
  `savingsMoveProblems`. It replies with what the sheet shows on its amount and review steps,
  including `termsAccepted` once this account accepted that vault's terms on this phone, and moves
  nothing. `moveSavings` is a payment whose **Operation** is `savings`. It checks the move's
  problems again, refuses funds going in unless its params name the vault whose terms the person
  accepted, and runs front-core's `Moves.add` or `Moves.withdraw` at the price the move's last quote
  read. front-core refuses with `move.quoteChanged` before the burn when less would now land. The
  **Session**'s move **Tasks** carry the move on from its burn. Once the person confirms a move in,
  the page records that vault's terms in the **Session**'s `savingsTerms`, as the web's move sheet
  does, so later moves into the same vault skip the review's terms box until the vault links new
  terms.
- **A request link.** wallet-features' `createAndStoreRequestLink` makes the web wallet's compact
  Receive code, `<wallet>/pay/<name>#…`, which asks for seven days. It carries the account's name
  and address. It sends no transaction. The **Session**'s requests store keeps the request before
  the app gets the link, so Activity lists one with an amount as Unpaid. Receive makes a new link as
  the person types, and the page cancels the one it replaces, as the web's Receive code does. Only
  the running page knows which link is newest, so one replaced just before iOS ended the page stays
  listed until it expires. Once a transfer pays it, Activity lists that transfer.
- **A request link's short form.** Copy and Share hand the newest link out through
  `shareRequestLink`, and the first hand-out publishes its short form, as the web's Receive does:
  wallet-features' `shortRequestLink` over the **Session**'s `shortLinks` part. The publish is one
  sponsored transaction with no passkey, which runs as an **Operation** the bell lists only if it
  fails. The reply is the URL to hand out: `<wallet>/request#…`, since the page's platform sets
  `linkHost` false, or the full link while the page can't publish one, such as on a deployment whose
  contracts state no link locator. The `requestLink` **Store** follows the newest link: the URL a
  hand-out gives, what the code holds and how the publish stands. The code holds the full link until
  a block holds the publish. A failed publish leaves a fresh short link, which the next hand-out
  shares and publishes, and Receive says so. Copy link marks the URL it copied, so it reads as
  copied only while a hand-out still gives that URL. Whoever copies or shares a link leaves the app
  next, so the hand-out that starts a publish holds background time until the publish's
  **Operation** holds the transaction's hash ([Leaving the app](#leaving-the-app)). Since the
  publish is an **Operation**, the page refuses a payment until it ends, as for any other (One
  payment at a time, below). The pay sheet waits only for the last payment, so a send confirmed
  while a publish runs fails with Another payment is on its way.
- **Fees.** A send, a withdrawal and a paylink pay through the ClaimFPC, on every network. An
  account's subscription is a private note held by the account that subscribed. An account that
  gained a backup passkey on the web wallet has a new address, so its note stays with its earlier
  account of one key. The **Session** gives front-core's fee-payer rule (`sponsorAccounts`) every
  key the account lists, and the rule pays through that earlier account (`mobileAuth`, in
  `src/app/session.ts`). The **Session** stores which account pays on each ClaimFPC under the
  account's prefix, as `feePayer`. Only the passkey that signed in signs, or the phone key the
  account lists. Sign-in counts the one-key accounts of the account's own keys as its own, so
  registering one never empties the PXE. The ClaimFPC pays at most `CLAIM_FPC_MAX_FEE_PER_GAS` per
  unit of gas, and the node refuses a transaction that offers less than the network's fee. So while
  the node's predicted minimum fee is above that cap, the account's `feesTooHigh` says so and Wallet
  shows the web wallet's notice, "zk.money is unavailable while network fees are high". The page
  reads this with front-core's `highFees().aboveCap`, the read behind the web wallet's notice, every
  minute while an account is signed in and the app is in front. A send, a withdrawal or a paylink
  reads it again first, and refuses with `sponsorship.feesTooHigh` while the fee is above the cap,
  before the TEE signer connects, before the passkey asks and before any proof. A read that fails,
  or takes longer than 15 seconds (`FEE_READ_MS`), leaves the payment to the node.
- **The TEE signer.** A payment needs the token's co-signer, which a balance does not. The first
  payment connects the **Session**'s TEE signer, and a send, a withdrawal and a paylink all wait for
  it.
- **One payment at a time.** The page runs one payment at a time, and refuses the next while an
  earlier page's **Operation** still runs, because the refusal reads the **Session**'s
  **Operations** (`payment`, in `src/app/engine.ts`). The reply comes when the flow ends, once the
  transaction is in a block or failed. From the moment the **Operation** holds the transaction's
  hash the chain decides, as it does once a web wallet tab may close. The page holds the app's
  background time a little longer, until the node has that transaction. The flow ends the
  **Operation**, or the **Session**'s settle **Task** does for a transaction the flow left to the
  chain. The settle **Task** fails an **Operation** whose transaction the node dropped. The node
  drops an expired transaction from its pool when it adds the next block, so while blocks come the
  wait ends by the transaction's expiry, at most 24 hours after it was made. When an **Operation**
  ends, the page reads the balance again and wakes the link sweep, ahead of their cadence. The sdk
  holds a send until the one before it is in a block, which takes a read once that one has ended.
  The page hears that wait through the page prover's turns, which it gives the sdk
  (`src/app/sendTurns.ts`), and meanwhile the run's `preparing` carries `waitsForLast`.
- **The app follows the payment.** Two Stores hold it. The page's `paymentRun` holds what only the
  page sees (`src/app/paymentStage.ts`): what it pays (`send`, `withdraw` or `createPaylink`, the
  amount, and the payee's name or a withdrawal's address), the flow it runs, when it began, a
  paylink's address once the flow names it, and its `step`, with `since`, when the step began. Each
  step starts where the page learns it: `preparing` at the request, `passkey` when the account's
  signer posts the hash, `proving` once the signature checks out, and `sending` when the app's
  native prover replies (`src/platform/nativeProver.ts`). A page that proves with bb.js proves
  inside the PXE, where it learns nothing until the **Operation** holds the hash. A run that fails
  carries the failure, and a closed passkey sheet sends nothing and leaves no run. One pure function
  moves the run, so a boundary heard outside its step changes nothing. From the hash on, the
  payment's **Operation** in `operations` says where it stands. The app joins the two
  (`followPayment`, in the app's `src/logic/payment/payment.ts`): the **Operation** is the newest of
  the run's flow that began with the run. The payment is the run's step until the **Operation**
  holds the hash, then `sent`, then `settled` in a block or `failed`, with `during` `sent`, when the
  **Operation** fails, such as when the node dropped it or it reverted in its block: a reverted
  payment never reads Sent. When five minutes pass with the **Operation** still `sent`, by the app's
  clock, the payment is `settled` with `inBlock` false, so Wallet can say no block has it yet, and
  it moves on once the **Operation** ends. A payment that fails before the hash is `failed` with the
  step it failed in. The page posts no balance with an ending, so for one poll the app can show
  `settled` beside the figure from before the payment.
- **A restart keeps the payment.** When iOS or Android ends the page or the app, the page loses its
  `paymentRun`, but the payment's **Operation** stays in the **Session**'s database. When the
  account opens again, the page rebuilds the run from the newest payment **Operation** an earlier
  page began (`lastPayment`, in `src/app/bridged.ts`): what a send pays from its transfer, what a
  withdrawal pays and its address from its withdrawal record, or what a paylink pays and its address
  from its link record, and `restored`, with `since` when its proof began. One whose **Operation**
  holds the hash comes back on `sending`, and the app follows the **Operation** to its block or its
  failure, as before the restart, with its five minutes counted from the proof. One the page was
  proving comes back failed with `tx.interrupted`, since no transaction left, as the **Session**'s
  sweep fails its **Operation**. One whose **Operation** ended before this page began, or one that
  never reached its proof, has already been said and does not come back. So Wallet's row and the
  payment notice, the hold on the next payment and Available survive the restart, and the page
  refuses the next payment until the **Operation** ends, as it did before.
- **A queued payment does not survive a restart.** A web wallet reload drops what the tab had not
  sent, through the **Session**'s sweep, and the app drops the payment its pay sheet queued behind
  the last one too, but says so. While the sheet waits, the page keeps that payment in the account's
  database (`queueAction` `hold`, `src/app/queued.ts`). It takes it out once the app asks for any
  payment (`asked`), or when the person cancels the queued one (`forget`). A page that opens the
  account and finds one there posts it as the account's `dropped`, and takes it out as it reads it,
  so only that page says it.
- **The wallet database keeps each payment.** The **Session**'s transfer scan stores the account's
  transfers, and its link sweep recovers each link the account made, address included, from the
  chain with the master key. Activity lists both (`src/app/activity.ts`).
- **`<wallet>` is the network's web wallet** (front-core's `walletBaseUrl`). `VITE_LINK_ORIGIN`
  names another, such as a local one for the sandbox, or `wallet.dev.zk.money` for the staging
  build, which runs on dev.

On the sandbox, a scripted run in a browser has the page send to another account's name, make a
paylink that the web wallet claims and make a request link that the web wallet opens, with a virtual
passkey standing in for iOS. On staging, an iPhone has signed in, paid and made paylinks with the
app, and a Pixel 7a has signed in and paid ([the Android app](./android.md#signing-in)).

## Claiming a paylink

A paylink's fragment is a bearer secret: whoever holds it can claim the money. So the page keeps it,
and the app holds only an id (`src/app/links.ts`).

- **Links reach the page.** `openLink` takes a URL the phone opened the app with, and `readScan` a
  scanned or pasted text. The page takes only https links on zk.money or one of its subdomains, with
  no port, and says what each is: `paylink` for `/link` and `/p`, `request` for `/request`, `/r` and
  a `/pay/<tag>` link with a fragment, `split` for `/split` and `/s`, `pay` with the tag for a plain
  `/pay/<tag>`, `connect`, and `unknown` for anything else. A paylink's fragment, a request link's
  and a split link's stays in the page's memory under a random id, and the same link gives the same
  id while the page holds it. A link the phone opened the app with is the page's shown link at once,
  and the page reads it. A scanned or pasted one is only held until the app shows its sheet, with
  `showLink({ id })`, so a link pasted into the top bar's search is held but not read. `closeLink`
  drops it. Nothing writes a paylink's fragment to storage, a Store, a log or a report, and a page
  that iOS or Android ends forgets it, so the app opens the link again. A request link's carries no
  secret, and the `linkRequest` Store hands it out in the link to the account's own request.
  `openLink` needs no account.
- **The `linkClaim` Store** is the page's own: the app follows it before any account signs in, and
  it outlives a sign-in (`src/app/linkClaim.ts`). It holds the paylink the app opened last: whether
  the page refused it (it doesn't decode, or it is an email-locked link, which the wallet no longer
  claims), whether the page still reads it with no amount to show, whether the reads missed the
  escrow's note, the amount, the sender's @tag and memo, its status by the chain's time
  (`unclaimed`, `claimed`, which also covers a link its sender cancelled, `expired` or `retired`),
  whether its window is open by the chain's time, when the block that opens it lands (on the
  rollup's slot grid, wallet-features' `secondsToOpeningBlock`) and when it closes, by the phone's
  clock, whether an account is signed in, and the claim the page ran. With no account, the page
  looks a short link up with wallet-features' `openShortLinkFlow`, and `watchLink` follows the
  escrow's reads on the page's `linkStatus` **Query**, over the boot's own wallet. Once an account
  signs in, it reads the link again through wallet-features' `openClaimFlow` in the account's
  **Session**, whose `linkStatus` is the page's. What it offers follows wallet-features'
  `selectClaimOffer`, the web's claim sheet's rules: no window, and so no claim, off an earlier read
  of the link alone, or once the reads missed its note, which `readLinkAgain({ id })` reads again.
- **The claim** is the bridged action `claimPaylink({ id })`. It runs the claim flow's claim, which
  moves the money to the account and pays through the link's voucher or the account's ClaimFPC rail,
  and asks for one signature. It is a payment like a send: the page runs one at a time, `paymentRun`
  follows its steps, and its **Operation**, `paylink-claim`, brings the run back after a restart. A
  link that funds a registration is claimed as an ordinary claim, since the page registers no name,
  and the Session's registration parts refuse (`src/app/session.ts`). The app has no claim to an
  Ethereum wallet.

The app shows the claim sheet over whatever shows (`src/views/ClaimSheet/ClaimSheet.tsx`,
`src/logic/links/`). The scanner opens it on a scanned or pasted paylink, the search on a pasted
one, and a link the phone opens the app with opens it through `links.show`. It shows the amount, the
sender and the memo, then one of: Claim, to the account signed in; Not open yet, with the time left
until the block that opens the window, before the chain's time opens it, and Claim stays off until
then even once the countdown reaches 0:00; Checking when this link can be claimed, with Claim off,
while the page places the window; Couldn't check when this link can be claimed, with Try again,
which reads the link again; Log in, on a phone that remembers an account; Open in browser, for a
link the phone opened on a phone with none; the claim's steps until the passkey answers; Already
claimed; Paylink expired; Can't read this paylink; Can't claim this paylink. A claim that goes and
fails turns the sheet into its outcome, Not claimed, which says the money is still in the paylink,
with Report and Try again (`src/views/PaymentOutcome/`). A refusal, a network that didn't answer, or
a failure the app has its own words for keeps the Notice Claim didn't go through, which says the
money is still in the paylink, with Report and Try again. Once the passkey answers, the sheet goes
and the payment notice carries the claim, as it does a send: Claiming $25.00 from @leo with its
beat, then Received $25.00 from @leo for a few seconds once a block has it. A claim that fails there
shows the red tile Money not claimed, which opens its outcome, Not claimed, as its row does, with
Report and Try again, which opens the sheet again while the page still holds the link. The page
keeps the link while Wallet carries the claim, since dropping it would stop the claim, and drops it
once the claim is in a block or another payment starts. Available takes nothing off for a claim.
Closing the sheet drops the page's hold on the link. The demo holds no paylink, and answers
`openLink` with `unknown`.

## Paying a request link

A request link asks whoever opens it to send money to its @tag. The page reads it and runs the web's
checks of it, and the app pays it with `send`, as it pays a contact's request
(`src/app/linkRequest.ts`).

- **Links reach the page** as paylinks do ([Claiming a paylink](#claiming-a-paylink)), and one inbox
  holds both kinds: `openLink` and `readScan` answer `request` with an id. A request carries no
  secret, but its fragment stays in the page all the same, so the app follows one kind of link the
  one way. A `/pay/<tag>` link's request must ask for that @tag, or the page refuses it as
  unreadable.
- **The `linkRequest` Store** is the page's own, as `linkClaim` is, so the app follows it before any
  account signs in. It holds the request link the app opened last: whether the page refused it (it
  doesn't decode to a request, its short form names something else, or it asks for a fraction of a
  cent, which the web never asks for and only a hand-built link carries), whether the page still
  reads it, who asks, the amount, absent for a request for any amount, and the note, why the checks
  refused it (`problem`, wallet-features' `PayProblem`), whether they failed for another reason such
  as the network (`failed`), what `send` pays it with once they pass (`pay`), whether it asks for
  the signed-in account's own @tag (`own`, with the link to share: a short link as wallet-features'
  `shortRequestUrl` builds it, so it stays short, and any other as `<wallet>/request#<fragment>`),
  and whether an account is signed in. A short link's lookup is wallet-features' `openShortLinkFlow`
  with `resolveShortRequest`. It stops after a minute with no answer, for a link whose publish never
  landed or a node the phone can't reach, and the page says the check failed (`failed`). The checks
  are wallet-features' `openSignedInRequestFlow`, which the web's pay page runs for a visitor who is
  signed in: the request's expiry, network and token. They don't look the requester up: the payment
  checks the @tag against the account the link was made for, as the web's send screen does. They
  read no account, so the page runs them over the boot's wallet whether or not one is signed in, and
  runs them again once an account signs in, as the web's pay page does when Log in brings the person
  back to it, so a request that expired meanwhile reads as expired. The sheet keeps the amount while
  they run again. `readLinkAgain({ id })` runs them again once they failed.
- **The payment** is `send` to the requester's @tag, with the request's id and `requesterPin`, the
  account the link was made for. wallet-features' `sendToContact` refuses to pay should the @tag
  name another account by then, as the web's send screen does. `paymentRun`, a queued payment and
  the payment notice's Try again carry `requesterPin`, so a send paid again is checked again. A
  payment that an earlier page left, which the page rebuilds from its Operation, pins the address it
  paid, so Try again after a restart pays that account or nothing. A request link that was already
  paid opens as one that wasn't, as it does on the web.

The app shows the request link's sheet over whatever shows (`src/views/RequestLinkSheet/`,
`src/logic/links/requestSheet.ts`), except a pay sheet that holds a payment the person confirmed: a
request link or paylink that comes then waits for the pay sheet to close (`links.hold`), since its
sheet would close the pay sheet and drop a payment that still waits to go. The scanner opens it on a
scanned or pasted request link, and a link the phone opens the app with opens it through
`links.show`. It shows the amount, or Any amount, Send to @tag and the note, then one of: Checking
the request link; Send $25.00, or Send for a request for any amount; Can't use this request link,
with the web pay page's reason; Couldn't check this request link, with Try again; Your request link,
with Share link, on the account's own, which keeps Share link under the reason when the checks
refuse it, as the web's pay page does; Can't read this request link; Log in, on a phone that
remembers an account; Open in browser, for a link the phone opened on a phone with none. Send opens
the pay sheet on the requester, with the request's amount and note, as a contact's request does, or
on the amount for a request for any amount. Share link opens the phone's share sheet on the
account's own link, as the web's pay page does on its own preview. Android's share sheet takes no
URL from React Native's `Share`, so the link is the message, under the pay page's share title. The
pay sheet carries the request from there, so Send closes the link. Log in keeps the sheet open, and
once the account signs in, the sheet checks the request again, then offers Send. For an account with
several passkeys, Log in lists them in its place in the same sheet, and the one the person picks is
asked for. The demo holds no request link, and its scanner refuses one. The page counts the open
where the web does (`src/app/linkRequest.ts` in the page): with no account signed in, once it has
read the request, as the web's pay page counts a visitor, and for an account, once the checks pass,
as the web's send screen counts one. wallet-features' `fireRequestOpened` sends `request_opened`
with source `link` and the amount's bucket, once per request while the page lives, and never for the
account's own request. A `send` that pays a request sends `request_paid` once it has its
transaction's hash, with wallet-features' `fireRequestPaid`, as the web's send screen does: source
`link` when the send carries a requester pin, else `contact`. Try again on a contact's request that
an earlier page left carries a pin, so it counts as `link`. The events go through the page's usage
sends, so they leave the phone only with the person's analytics consent. The request link's sheet
and the claim sheet share their frame (`src/views/LinkSheetFrame/`), their Log in and Open in
browser steps with the notices for a link being read or refused (`src/views/SignedOutLink/`), and
the rule that picks between Log in and Open in browser (`src/logic/links/signedOut.ts`). Each keeps
its own words. Where the web's pay page says the same thing, the request link's sheet takes its
words from the pay page's copy (wallet-features'
`requests/RequestLandingScreen/RequestLandingScreen.copy.ts`): the title, Any amount, Send to @tag,
each problem's reason, Can't read this request link and the line under it, Log in and Try again.

## Paying a split link

A split link carries a bill that a zk.money user split: each share with its payer's name and amount,
and open places for payers the list doesn't name. The page reads the split and places the signed-in
account in it by the web's rules, and the app pays a share with `send`, as it pays a request link
(`src/app/linkSplit.ts`). The app pays only from the account's balance. The requester's side is
[Splitting a bill](#splitting-a-bill). Only the staging build reads split links
([The production build's settings](#the-production-builds-settings)).

- **Links reach the page** as request links do ([Paying a request link](#paying-a-request-link)):
  `openLink` and `readScan` answer `split` with an id, and the one inbox holds it. The web's scan
  reader sends a short link to the request page, so the page reads a scanned request link whose
  fragment decodes to a split as a split.
- **The `linkSplit` Store** is the page's own, as `linkRequest` is, so the app follows it before any
  account signs in. It holds the split link the app opened last: whether the page refused it (its
  fragment holds no split), whether the page still reads it, whether no split is on chain under it
  yet (`missing`) or the read failed (`failed`), the requester's @tag, the note, the total and how
  many people split it, and each share with its payer's name, its amount as the list shows it and as
  `send` pays it, whether it is paid, and the request id that pays it. Then the list as
  wallet-features' `splitPicker` builds it for the web's split page: the shares still owed, who has
  paid, and the open place, or the open places by amount where their amounts differ. For an account
  signed in, wallet-features' `splitLandingStep` adds the share it pays without a pick, its own or
  the one open place (`taken`), the share its sends already pay (`sent`), and whether its sends are
  still unknown (`checking`). As on the web, a payer pays only for themselves and the requester pays
  for nobody (`mine`). The sends are the account's transfers and its payments under way (`sends` in
  `src/app/account.ts`). The reads are wallet-features' `splitReads` over the boot's wallet, every
  minute while the sheet shows, and `splitArrivals`, every 5 seconds while the split is not on chain
  yet, so a link shared before its publish landed opens within seconds of it. A sign-in reads the
  split again, and `readLinkAgain({ id })` reads it again once its read failed.
- **The payment** is `send` to the requester's @tag with the share's amount, the split's note, the
  share's request id and `requesterPin`, the account the split was made for, as a request link's
  payment is. The request id is front-core's `splitShareRequestId`, as on the web, so the send
  fulfills the request the web's would, and the sheet finds it among the account's sends.

The app shows the split link's sheet over whatever shows, as it shows a request link's
(`src/views/SplitLinkSheet/`, `src/logic/links/splitSheet.ts`). The scanner and the top bar's search
open it on a scanned or pasted split link, and a link the phone opens the app with opens it through
`links.show`. Its title is the bill's note, or Split a bill. Under it, the list says what the bill
came to, how many split it, and to pick your name, which VoiceOver also names the list by. Log in
and Open in browser say whom to pay, Pay @tag, and the steps with nothing to pay say nothing there,
as on the web. Then one of: Checking the split; Almost ready, while the split is not on chain yet;
the list; You paid $31.00, with @tag will see your share of the note as paid and Done, for the share
the account's sends already pay, as the web's pay sheet shows a share already paid; Your split, for
the requester; @tag cancelled this request; Everyone has paid their share; Couldn't open this split,
with Try again; This link could not be read; Log in, on a phone that remembers an account; Open in
browser, for a link the phone opened on a phone with none. The list follows the web's split page,
with the design system's `PickRow`: each name still owing is a radio with its initial and amount,
and who has paid is dimmed, with Paid in green. Continue opens the pay sheet on the name picked, and
stays off until one is picked and while the page doesn't know whether the account's sends pay a
share. Under it, the I'm not on the list button, off while Continue is, takes the open place, or,
where the open places' amounts differ, shows them by amount under Pick the amount you're paying,
each with Pay or Paid, and a back arrow to the names. A list that names nobody still owing opens on
the amounts, with no back arrow. Where there is no open place, the list says Not on the list? Ask
@tag to add you. The share the account pays without a pick, its own or the one open place, opens the
pay sheet at once, as the web's does. The web's split page also takes a crypto wallet, a bank or a
pay app, which the app doesn't, so the sheet offers Open in browser for those under the list. The
pay sheet opens on the requester with the share's amount and note, as the web's share sheet shows
it, and carries the share from there, so the link closes. The demo holds no split link, and its
scanner refuses one. The page counts no open of a split link, and counts a share's payment as a
request link's, where the web counts both with `split`.

## Splitting a bill

The requester splits a bill in the app as on the web: the page runs wallet-features'
`openSplitFlow`, `openSplitPageFlow` and the pay-details saves over the account's Session, and the
app draws their state (`src/app/splits.ts`, `src/protocol/splits.ts`). Only the staging build splits
a bill, as only it reads split links: the page refuses every split request and Store while
`splitBill` is off.

- **The form** is the `splitForm` Store and the `splitFormAction` request. `open` builds the web's
  flow, each other action runs one of its commands, and `close` ends it. The Store projects the
  flow's state with `splitFormView`'s figures in dollars, as the web's form shows them
  (`src/app/splitForm.ts`). `create` saves the split and publishes it in one sponsored transaction,
  with no passkey, and sets `created`, which opens the split's page.
- **The split's page** is the `splitPage` Store and the `splitPageAction` request: `splitPageView`
  over the account's full transfer feed, and the flow's sheet, busy state and failure
  (`src/app/splitPage.ts`). Confirm and cancel publish with no passkey; Send again resends the
  share's request over XMTP. The shares whose request didn't reach their payer carry `unsent`, from
  the form that made the split.
- **The account's splits** list in the activity as the web lists them: the page folds a split's
  unpaid share requests into one `split` row with wallet-features' `withSplitEntries`, which opens
  the split's page.
- **The other ways to get paid** are the `payWays` Store and the `savePayWay`, `removePayWay` and
  `bankFormats` requests, over the web's `savePayDetails` (`src/app/payWays.ts`). A way's words and
  its bank formats come from the web's copy. The app doesn't lay out a bank account's numbers as
  they are typed, as the web's form does.
- **The Session runs the web's Tasks** for both: `payDetailsRebuild`, `payDetailsPublish` and
  `splitTasks`, even when `splitBill` is off, so repayments and split updates for web-created splits
  still sync and publish on chain.

The app opens the form from the Receive sheet's Split a bill row or from Request link
(`src/views/SplitFormScreen/`). Its second step, How can they pay?, adds, edits and removes a way in
one sheet (`src/views/PayWaySheet/`). The split's page follows the web's (`src/views/SplitScreen/`):
who has paid and who owes, the QR code and link, Confirm for a payment made another way, Cancel
request, and Everyone's paid. The bell lists a payer's word that they paid a share another way, and
a tap opens the split's page. Saving a way, removing one and reading the banks' formats are requests
of their own, since the sheet waits for each reply. The demo holds no split and shows no Split a
bill row.

## Cancelling a paylink

A paylink the account made can be taken back while nobody has claimed it, inside the window its
escrow leaves its sender (`src/app/activity.ts`, `src/app/bridged.ts`).

- **Activity offers it.** The page marks a made link's item `cancellable` while front-core's feed
  offers its cancel (`creatorAction` `cancel`): the link is unclaimed, this account made it on this
  rollup, and by the chain's time its refund window stays open for longer than a proof takes. The
  feed reads the chain's time from the page's `chainClock`, which polls the node's tip every 5
  seconds while the activity is followed. The app follows it for as long as an account is signed in,
  as the web wallet's feed does. A link past its expiry, which the web wallet offers to reclaim, is
  not offered.
- **The cancel** is the bridged action `cancelPaylink({ id })`, with the item's id. The page takes
  the link the activity lists by that id and runs wallet-features' `recoverSponsoredLink`, which
  pays the escrow back to the account through the ClaimFPC and asks for one signature. The flow
  decides from the chain's time, as the web's does. It is a payment like a claim: the page runs one
  at a time, `paymentRun` follows its steps, and its **Operation**, `paylink-reclaim`, brings the
  run back after a restart. A claim that lands first spends the escrow, so the cancel reverts and
  moves nothing. Its failure then carries `linkCancel: "spent"`, or `"windowClosed"` when the
  chain's time left the window first, and holds no report.

The app shows Cancel link on the made link's detail sheet while its item is `cancellable`
(`src/views/TxDetailSheet/TxDetailSheet.tsx`). It opens the Content System's destructive
confirmation in the same sheet: Cancel this paylink?, the amount that goes back to the balance, Keep
link and Cancel link. Then come the cancel's steps and how it ended: Paylink cancelled, Already
claimed, Too late to cancel, or, for a cancel that went and failed, its outcome, Paylink not
cancelled, which says the paylink still holds the money, with Report and Try again
(`src/views/CancelLink/`, `src/logic/links/cancelLink.ts`). A refusal, a network that didn't answer,
or a failure the app has its own words for shows Couldn't cancel paylink instead, with Report and
Try again. The detail and the cancel share one sheet, which can't be closed while the cancel
prepares, asks for the passkey or proves. Once the cancel is on its way to the network, the page
carries it on without the sheet. Until the node has the cancel, the sheet reads how it ended from
the page's reply, not from the link's row, which changes as the page reads the link again. Once the
node has it, a failed reply can't say that nothing moved (wallet-features throws `TxInFlightError`),
so the sheet follows the cancel's Operation, as a claim's sheet does. The payment notice leaves the
cancel to the sheet, and Available takes nothing off for it. The demo cancels its sample link back
to its balance.

## Cancelling a request link

A request link the account made offers Cancel request on its detail sheet while it is open and the
page has seen no payment to it (`openRequestLink`, in `src/logic/activity/activity.ts`). It asks
first in a native alert, in the web's words (wallet-features' `CancelRequestLinkModal.copy`): Cancel
request?, This will remove the request from your list and can't be undone, Keep and Cancel request.
The page's `cancelRequest` cancels the request and tells nobody, as the web's does. The sheet closes
once the page confirms, and Activity stops listing the request. The link stays payable until it
expires, and a later payment still lands and counts the request as paid, so a link whose payment the
page has already seen offers no cancel, though the web's does. A request already paid or cancelled
says so in place of the button. The demo cancels its sample request link too.

## Creating a passkey

`createPasskey` creates a passkey for a name and holds what it derives from in the page, for the
account that follows. It registers nothing, and the page refuses it once an account has signed in.
The rules are the web wallet's: the page runs passkey-web's `runPasskeyCreation` on a phone, which
checks the route, the provider and the backup flag, and reads the PRF again when the creation gave
none. Only the ceremony underneath is the app's (`src/platform/passkeyCeremony.ts`), so no rule has
a second copy.

- **The app asks, during a sign-up the user confirmed.** The sign-up screen sends `signUp` through
  `requestCreating`, which also accepts `createPasskey` and nothing else. While that request runs,
  `PasskeyCreator.swift` asks iOS under the rule in `PasskeyLeave.swift`: the page may ask for one
  passkey within two minutes, while the app is in front, and then read that passkey's PRF once,
  within two minutes of the creation. It refuses any other time, and a read of any other passkey.
  iOS makes the app active again only after the creation's sheet has gone, and the page asks for the
  read at once, so the read waits for the app to come back, as a payment's signature does, and is
  refused if the request ends first. `pnpm test:swift` runs the rule's cases.
- **The page writes the passkey's name and handle, and a backup's `backup` (below), and nothing
  else.** The handle carries the name, as the web wallet's does, so a sign-in on any device reads it
  back. Swift picks the challenge, and the domain and the salts come from `passkey.json`, as for a
  sign-in. iOS asks for user verification, because a PRF read without it is another secret.
- **The PRF outputs go from Swift to the page**, as the reply to the page's own message, and never
  through the app's JavaScript. iOS hands back the attestation object, and the page reads the new
  key, its flags and its provider's id from it with passkey-web's parsers.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Swift keeps the new
  passkey's id as the one that signs, as a sign-in does. The page creates one only while no account
  is signed in, so the id of a signed-in account's passkey never changes.
- **A closed sheet creates nothing.** The request ends as `aborted`. A sheet closed at the read ends
  it the same way, after iOS saved the passkey. Any failure after iOS saved the passkey carries
  `passkeyWritten`, so a screen can say a passkey was saved, as passkey-web's refusals do.
- **iOS creates a sign-up's passkey on this phone, or from iOS 26.5 on, on a security key**
  ([signing in](#signing-in)). The key's passkey is discoverable and ES256, with user verification
  and both salts, as the web wallet asks on a phone. Its answer carries the key's `transports`, by
  which passkey-web tells a security key, and the account's PRF output comes from the first slot.
  passkey-web's phone route refuses another device's passkey that names no key's transports, such as
  another phone's over QR, once that device has saved it. The web wallet on a phone has the same
  gap. If the creation gives no PRF output, the read asks for Face ID, or for the key, a second
  time.
- **A phone with no screen lock creates nothing.** iOS and Android need a passcode or screen lock
  for a passkey, so the app checks for one before it opens the sheet (`LAContext` on iOS,
  `KeyguardManager` on Android). It also reads the platform's own refusal for that reason, since the
  check and the sheet can disagree. It answers the page with `PasskeyRefused` in place of the
  passkey's answer, and the request ends as core's `WalletError` code `passkey.noScreenLock`. A
  phone without one is no fault, so the failure carries no report id and the app offers no Report.
- **A backup passkey has leave of its own.** At a sign-up's `choosing`, a screen sends
  `signUpAction` through `requestBackupPasskey`, and the page runs passkey-web's
  `runBackupPasskeyCreation` over the same ceremony. Its `create` carries `backup`: `where`, a place
  `backupPasskeyPlaces` offers (`securityKey` or `manager`), and `exclude`, the sign-up passkey's
  id, which the sheet excludes so the manager that holds it refuses. That refusal answers
  `PasskeyRefused` with `excluded`. iOS's refusal for an unverified passkey domain answers
  `unverified`, as for a sign-up, and marks only the backup's request. A security key goes through
  `ASAuthorizationSecurityKeyPublicKeyCredentialProvider` on iOS, offered from iOS 26.5 on, as at a
  sign-up ([signing in](#signing-in)), and through Credential Manager's `security-key` hint on
  Android. The answer carries the new passkey's `transports` when the platform gives them, by which
  passkey-web tells a security key. The backup's request runs inside the sign-up's, so
  `PasskeyLeave.swift` and `PasskeyCreator.kt` hold a second leave for it, and the sign-up's passkey
  stays the one that signs and that the phone remembers.
- **A sandbox build replays a recording.** iOS cannot ask under `localhost`, so
  `createPasskeyFromRecord` takes a `RecordedCreation`: the handle, iOS's answer and the read. Like
  a recorded sign-in, it must come from a passkey to throw away. A release build refuses it.

A test build on an iPhone, with a button added for the test, and a debug build on a Pixel 7a, called
through its debugger, have each created one, and both phones gave the PRF outputs at creation. On
the web wallet's phones, iCloud Keychain, 1Password, Google Password Manager and Proton Pass on iOS
give them at creation, while Samsung Pass and managers that report no id take the read. A security
key without `hmac-secret-mc`, such as the YubiKey tried on iOS 27.2.1, gives none, so a passkey on
it takes the read, which asks for the key a second time. On 2026-12-14, a staging build with this
rule read the PRF of a backup passkey on that YubiKey on Théo's iPhone. No phone has shown yet how
iOS refuses a backup in the manager, or on the key, that holds the sign-up passkey, and none has
signed in or paid with a passkey on a security key. The sign-up passkey's own read has not run on a
phone, and no sign-up has made its passkey on a security key yet. A failed creation leaves the
passkey on the phone, where the person deletes it in the Passwords app: the page's call that asks a
browser to forget one does not reach iOS.

## Signing a payment

An account verifies a passkey's signature over a transaction's hash. So a payment needs the passkey
to sign a hash the page built, which is what [signing in](#signing-in) never lets a page do.

- **The page asks, and Swift decides.** The page posts the hash to the app (`src/platform/host.ts`).
  `PaymentSigner.swift` asks iOS only while a request the user has just confirmed is running: a
  screen sends a payment through `requestSigned`, which allows one signature for the length of that
  request, and for two minutes at most. The native module takes only the requests the page's signing
  policy names ([A flow on the bridge](#a-flow-on-the-bridge)). It runs one such request at a time,
  and it refuses a hash that arrives at any other time. A hash can arrive while the app is not in
  front: an alert from iOS, the notification shade or Control Center can come up just before it.
  Then the signature waits for the app to come back, inside the same two minutes, and the sheet
  shows only once it is back. The signature is refused if the window runs out or the request ends
  first. `SignatureWindow.swift` holds that rule, and `pnpm test:swift` runs its cases. Android's
  signer follows the same rule ([the Android app](./android.md#signing-a-payment)).
- **Only the passkey that signed in signs.** Swift keeps that passkey's id from the sign-in and asks
  iOS for it alone, from a security key when the phone saw it on one ([signing in](#signing-in)).
  The page never names a passkey. Swift forgets the id whenever a page loads, which a sign-out and a
  page whose process ended both lead to. A phone key the account lists signs in the passkey's place
  ([The phone key](#the-phone-key)).
- **The page checks the answer** before it proves anything (`src/app/signer.ts`): the signature is
  the account's key's, by passkey-web's `signatureMatchesKey`, and it is over the hash the page
  asked for.
- **Swift cannot read what the hash pays.** The page builds it, so the passkey sheet approves
  whatever the bundled page built for the request the user confirmed.
- **A closed sheet sends nothing.** The request ends as `aborted`, the page's `paymentRun` empties,
  and the pay sheet returns to the step it was confirmed from with no message.
- **A sandbox build cannot pay.** It signs in with a recorded answer, and a recorded answer cannot
  sign a new hash.

## The phone key

An account can hold a second key beside its passkey: the phone key, a P-256 key that the Secure
Enclave or Android's Keystore makes, and that only Face ID or a strong fingerprint approves, never
the passcode (`PhoneKey.swift`, `PhoneKey.kt`). The account installs it as a backup passkey through
the web's shared backup code, with a 16-byte credential id, `zkpk` then 12 random bytes, and a
random 32-byte secret that stands in for a PRF output, and the page seals the master key to that
secret (`src/app/phoneKey.ts`). No contract or shared package tells it from a passkey: its answers
are a passkey's bytes, and `pnpm test:phone-key-parity` runs them through every account verifier.

- **A sign-up offers it once the passkey is saved.** The app sends `signUp` with `secondKey` when
  the phone can make one, and the page waits at `choosing` while the phone can read the new
  account's slot. `signUpAction` answers. `phoneKey`, sent through `requestPhoneKey`, has the app
  make the key while that request runs (`adding`), and `skip` goes on with the passkey alone. A
  closed prompt goes back to `choosing`, and a sign-up that fails later keeps its choice for the
  next try.
- **The page and the app trade three messages, each naming a slot.** `phoneKey` reads the key in a
  slot with no prompt: `none`, `ready`, `invalidated` once Face ID or the fingerprints changed, or,
  on iOS, `unavailable` while Face ID can't approve it. `makePhoneKey` makes one in the slot the
  page names, only inside a `requestPhoneKey` the user confirmed, within two minutes, and the app
  deletes it when that request fails, as when the page ended before it sealed the key.
  `signPhoneKey` signs a payment's hash with the key in the slot it names, inside the payment's one
  signature, as `sign` does. The secret goes from the Keychain or the Keystore to the page, never
  through the app's JavaScript.
- **It signs payments in the passkey's place.** The page reads the account's key before each
  signature, and asks the passkey when the account doesn't list it or it can't sign. So a change of
  Face ID or fingerprints moves the next payment to the passkey, with the account still open. While
  Face ID or the fingerprint check can't approve it, as in a lockout, `signPhoneKey` answers
  `{"unavailable":true}` with no signature. The payment keeps its one signature, and the passkey
  signs it. The payment's `phoneKey` says the phone key asks, so the pay, Savings, claim and cancel
  sheets name Face ID, Touch ID, or fingerprint or face in place of the passkey.
- **Each account has its own phone key.** It sits in the account's slot, named by a hash of the
  account's master key, which stays the same when a key's add moves the account to a new address
  (`phoneKeySlot`). A key made for one account never touches another's. The page offers one to an
  account whose slot holds none, one that signs no more, or one the account doesn't list, and the
  new key takes that one's place. A sign-up whose page ends between sealing its key and opening the
  account leaves that key in a slot no account reads, and the app never deletes it. A key its
  account lists stays: a log out keeps it, and the account signs with it again at its next sign-in
  on the phone. The one key a phone made before accounts had slots sits in the empty slot, and the
  account that lists it still signs with it. The phone key's secret stays on the phone, and on iOS
  it outlives the app's deletion, as the Keychain does, so an account that signs in again after a
  reinstall takes its key back.
- **The passkey still opens the account.** A sign-in reads the keys in the slots its passkey's
  master keys name, and the empty slot's, so a new account whose @tag still registers opens with its
  passkey alone too.
- **It logs in to its own account.** With the multi-passkey flow, a sign-in's reply names the slot
  of the phone key the account lists (`phoneKeySlot`), and the native module keeps it with the
  remembered account (`RememberedAccount.swift`, `RememberedAccount.kt`). An account remembered
  before then gets its slot at its next sign-in or Face ID unlock. The module's `phoneKeySignIns`
  lists, off the main thread and with no prompt, the remembered accounts whose slot holds a ready
  key, and Log in offers each while Unlock with Face ID is on, as one more key in the account's list
  of passkeys ([Signing in](#signing-in)). Choosing one has the module read the key and its secret
  behind one Face ID glance or fingerprint (`signInWithPhoneKey`: on iOS the secret's Keychain item
  with a checked context, on Android the sealed secret decrypted through `BiometricPrompt`'s
  `CryptoObject`), and hand them to the page's `phoneKeySignIn` with the account's @tag and its
  remembered passkey's id, so the secret never enters the app's JavaScript. A release build refuses
  that request from JavaScript. The page reads the keys L1 lists for the tag, finds the phone key's
  envelope by its credential id, opens the master key with the secret as a backup passkey's PRF
  output would, and runs step 3 of [Signing in](#signing-in) under the listed keys (`phoneKeySignIn`
  in `src/app/signIn.ts`). No passkey answers, so no gate on a passkey's answer applies. The account
  then opens with its remembered passkey as its key: that passkey is the account's root, the kept
  account's key and the one that signs what the phone key can't. `byPhoneKey` says the phone key
  logged in. A key whose Face ID or fingerprints changed, one the slot no longer holds, and one the
  account doesn't list end with words that say to log in with the passkey, and Log in drops that
  key's option until an account signs in. A lockout, a face or finger that didn't match, or any
  other failure that says nothing of the key leaves it to try again. With Unlock with Face ID off,
  the page refuses `phoneKeySignIn`, as it opens no kept account. A new account whose @tag still
  registers lists no keys on L1, so Log in offers no phone key for it.
- **Settings shows the account's keys.** `accountProtection` rates the passkey that signed in, as
  its creation or its sign-in answer gave it, and names the second key: this phone's phone key for
  the account, ready or stopped since Face ID changed, a passkey, or another phone's phone key. The
  page tells that last one by the `zkpk` that starts its credential id on L1, since every second key
  installs as a backup envelope. Account protection lists the keys in one order, the sign-up
  passkey, the backup, then the phone key. On an account with two keys, it badges the one that
  logged in on this phone. The page says when the phone key did (`byPhoneKey`), and keeps that with
  the account, so a Face ID reopen still knows. On an account with two passkeys, Settings also says
  under the @tag which one logged in, unless the phone key did (`listedKeys` and `loggedInWith` in
  `src/logic/protection/protection.ts`, ZKT-1226's 2.3). Only a passkey's creation names its
  manager, so after any later log-in the app shows the manager, or the security key, that the phone
  remembers for that passkey (`withRemembered`).

## A backup passkey at sign-up

A sign-up can add a backup passkey as its second key, in place of a phone key, as the web wallet's
sign-up does. The rules are the web's: the page runs passkey-web's `runBackupPasskeyCreation` on a
phone, which admits the backup's manager, refuses the sign-up passkey's own manager, and reads the
PRF again when the creation gave none (`createBackupPasskey`, in `src/app/passkeyCreation.ts`). The
page seals the master key to the backup through the same shared code as a phone key
(`sealSecondKey`, in `src/app/phoneKey.ts`).

- **The app says which second keys it offers.** `signUp`'s `secondKey` carries `phoneKey` when the
  phone can make one and `backupPasskey` when the app can create one. The page waits at `choosing`
  while it can offer either, and the sign-up's `phoneKey` says whether it offers a phone key, which
  it does while the phone can read the new account's slot.
- **The person picks where it goes.** `signUpAction`'s `backupPasskey` names a security key or a
  password manager, and the page asks the app for a passkey there, with the sign-up passkey's
  credential id to exclude (`PasskeyBackup`, in the creation's body). A manager that holds the
  excluded passkey answers `PasskeyRefused` `excluded`, and the page words it as passkey-web's
  same-manager refusal. The page sends it through `requestBackupPasskey`, which lets the app create
  one passkey while the sign-up passkey stays the one that signs.
- **A refused or closed creation goes back to `choosing`.** The person picks again, or goes on with
  the passkey alone. A backup iOS refused for an unverified passkey domain goes back the same way,
  with no report id, and the app says to try again later. A passkey the web's rules refused, or
  whose seal failed, stays where it was made, since the page can't delete it, and the failure says
  so (`passkeyWritten`). A backup whose credential id is longer than a backup key carries is refused
  as the web refuses it.
- **The app signs in and pays with a backup on a security key** as with a sign-up's passkey on one
  ([signing in](#signing-in)), on Android and from iOS 26.5 on. A sign-in that names no passkey
  offers the key. A remembered account's sign-in names the passkey that last signed in, so after a
  sign-up it asks for the sign-up's passkey, not the backup.
- **The ready card rates both keys.** Once the backup is sealed, `signUpAction` answers its rating,
  as the sign-up's passkey is rated: its manager, whether it is a security key, and whether it lives
  on one device.
- **The sign-up passkey reopens the new account.** L1 lists none of its keys until its @tag
  registers, so the page saves the account's key set as it opens it, and a sign-in tries that set as
  it tries a phone key.

## A later key's add

An account with one key can add its second later, from Settings › Account protection: a phone key or
a backup passkey. The add is the web wallet's backup passkey add, the shared rotation flow, one key
to two: the sign-up passkey signs the change, a funding pays the network, and the balance moves to
the key set's address.

- **The page holds what the web's backup sheet holds.** `openKeyAdd` (`src/app/keyAdd.ts`) reads the
  keys L1 lists, the saved add, its drive and funding, and the add's conditions, and its screen is
  the one wallet-features' `selectBackupScreen` picks. The web's sheet reads them through React
  hooks; the page reads them over the same exported selectors. `keyAddView` words that screen as the
  `keyAdd` Store.
- **Each step runs from a tap.** `keyAdd` runs the taps that sign nothing. `keyAddCreate` makes the
  key the person picked, which the app lets make a phone key or create a backup passkey.
  `keyAddSign` runs the step the passkey signs once: the change, the funding, or the move's next
  part. The funding's one signature also covers the move's first parts; the rest each take a tap.
- **The add funds at the standard speed.** The app shows one fee and one time.
- **Payments wait while the balance moves.** The account's `moving` says so, and the page refuses a
  payment with `backupPasskey.balanceMoving`. A paylink or a Savings move also waits until the add
  switched the account, as the web's action gate says.
- **The page opens again on the key set's account.** Once the add saved its switch, the page keeps
  the key set's account for Face ID as Unlock with Face ID says, hands it to the app's memory
  (`handOffAccount`), and reloads. The page that loads takes it back once (`takeHandedAccount`) and
  opens it without asking, so the person stays signed in with Face ID on or off. Nothing of it is
  stored, and a closed app holds none. A page whose account the app didn't take stays as it is, and
  a sign-out before the reload hands nothing over. Reading the add's records again reloads the same
  way. The add's records stay in the namespace the account was opened in, so the reload finds its
  unfinished move.
- **The add holds the phone's other accounts.** The page notes the @tag of the account an add runs
  on outside any account (`keyAdd/runsOn`), so the welcome knows it with no account open. The add
  saves the note before its funding can go, and a note that fails to save stops the funding. Until
  the add ends, Remove, a sign-up and another account's sign-in stop with
  `backupPasskey.attemptPending`, since each would delete the records the add goes on from. Each
  waits for the note, and stops when the note can't be read. The app says so before it asks for a
  passkey wherever it knows the account.
- **Paylinks made elsewhere count too.** The add waits for the Session's paylink sweep, which
  rebuilds the open paylinks the web made, as the web's add does.
- **A funding held at the deposit address shows, and the app doesn't recover it.** The web's
  recovery runs over its own record of the add. Until that attempt ends, the account stays
  switching, so new paylinks and Savings moves wait.
- **A cancelled add's phone key gives way to the next.** The phone deletes a phone key only in the
  request that made it. After a cancel, the key stays in the account's slot and no account lists it,
  and the account's next phone key takes its place. While the add runs, it holds its key, so the
  page makes no other in that slot.

## Proving

A transaction carries one proof, the Chonk proof, and making it is the step that needs a phone's
memory and time. The app makes it natively when its build holds
[the native prover](./native-prover.md) of the page's Aztec version. Otherwise the page makes it
with bb.js, as the web wallet does on an iPhone. The state's `prover` says which.

The page gives the PXE Aztec's own prover with one method replaced (`src/platform/nativeProver.ts`).
That method writes the transaction's steps with Aztec's `serializePrivateExecutionSteps`, sends them
to the app, and reads the proof back with `ChonkProofWithPublicInputs.fromBufferArray`. The rest of
that prover, which simulates the kernel circuits, runs in the page as before. The page calls Aztec's
code and copies none of it.

In the app, `ChonkProver.swift` writes the steps to a file and calls the framework's `zkm_prove_v6`
on a thread with an 8 MB stack, the size barretenberg's command line proves on. In normal memory
mode the page streams each step as the PXE makes it instead, and falls back to `zkm_prove_v6` when
the stream fails ([Streamed proofs](./native-prover.md#streamed-proofs)). `ChonkProver.swift`
returns the proof in the two forms the PXE takes.

- **The steps are the transaction's private inputs.** Their file is unreadable while the phone is
  locked, and is deleted when the proof ends. A launch deletes the file of a proof that a killed app
  left behind.
- **The app ships part of the CRS, and downloads the rest.** The app carries the first 2^18 BN254
  points, 8 MiB, which the prover's build checked against a hash in its pin. Before each proof the
  app copies them into its caches if they are missing, since iOS may empty the caches. A proof that
  needs more points downloads all it needs over plain HTTP, from the first point, and replaces the
  copy in the caches. The prover checks what it downloads against hashes built into the framework
  before it keeps it. Later proofs read the kept copy unchecked.
- **Every phone proves in normal mode.** The framework is barretenberg's v6.0.0 release
  ([its pin](./native-prover.md#the-pin)), whose low memory mode takes about as much memory as
  normal mode, and more time. So a phone needs what a normal proof takes, which
  [the prover's doc](./native-prover.md#what-normal-mode-asks-of-a-phone) weighs against iOS's
  limits. Only a debug build can take low memory mode, from a launch argument (`ChonkProver.swift`).
- **A low memory proof needs 1 GiB free on disk.** The app refuses to start one with less. The
  figure is a guess, from an earlier pin whose low memory mode wrote its files. Barretenberg 6.0.0
  creates its files in the app's temp folder but maps them privately, so nothing reaches the disk.
- **A proof pauses once the app's background time runs out.** The app holds about 30 seconds of it
  while a proof runs ([Leaving the app](#leaving-the-app)). Then iOS suspends the app, and the proof
  goes on when the app returns. It is lost if iOS ends the app first. On iOS 26 and later, a
  payment's continued processing task keeps the app running past that time.
- **Each proof writes to the device log, in Release too**, under the app's bundle id with the
  category `prover`: when it started, then how long it took, its memory mode, whether it succeeded,
  the proof's size, and how many files and bytes of the CRS it downloaded. The framework downloads
  inside its one call, so a proof that downloaded counts that time in its own, and the next proof
  shows proving alone. A proof the app was suspended through counts the suspension too. The app
  compares the CRS files' sizes, not their dates, which the App Store asks a reason for. The log
  holds those numbers and the mode, never the steps or the proof. A failure names its step,
  `free storage`, `files` or `framework`. Its reason is the framework's own text, which could quote
  an input, so the log keeps it private, and a device shows it only to an attached debugger.
- **The app carries one Aztec version's prover.** `scripts/sync-prover.mjs`, the module's podspec,
  `ChonkProver.swift` and `EngineHost.swift` name version 6. An app that carries a second version,
  as during a migration, needs each of them once more.
- **The app's minimum is iOS 18.4.** The app links the framework, which loads on no earlier iOS.
  Signing in also needs iOS 18.0, the first iOS that gives an app a passkey's PRF outputs.
  `app.config.ts` and the module's podspec set it, and `pnpm prover:sync` refuses a framework that
  needs a later iOS than either.

A simulator cannot prove one of the wallet's own transactions natively: it holds no passkey that
could sign one. An iPhone 16 Pro proved them natively with a staging build of the earlier pin from
2026-11-15. One proof there took about 4 seconds, read from the app's file dates, because that build
came before the proof log above. No iPhone has run the v6.0.0 framework yet. In the simulator, the
app proves upstream's benchmark transactions with it
([the prover's doc](./native-prover.md#parity-test)).

## Where keys rest

The page's two databases hold what an account must keep from anyone else. From a sign-in until
`signOut` or another account's sign-in deletes it, the PXE's data holds the account's viewing keys,
which read its whole history and balance. The wallet database holds the secret of each link the
account made, which claims the link's funds. Both sit in the web view's storage, which iOS puts in
device backups: WebKit keeps a site's storage out of backups for its first 24 hours only.

So the page encrypts both with a key the app keeps on the phone. The kv-store's sqlite encrypts the
databases' files with ChaCha20, block by block, under that key (`src/platform/pageStores.ts`). The
app keeps the key in the Keychain as a `WhenUnlockedThisDeviceOnly` item
(`modules/wallet-engine/ios/StoreKey.swift`), which iOS wraps with the phone's own key in every
backup. A backup restored onto the same phone opens as before. On another phone, whether from a
backup or a transfer, the databases are ciphertext that no key there reads. On Android, the module
keeps the key wrapped by a Keystore key and leaves the web view's storage out of backups and
transfers ([Android](./android.md#where-keys-rest)).

The page asks for the key each time it boots, and the app makes one on the first ask. A locked phone
neither gives nor saves the key, so a page that boots while the phone is locked waits for the user
to unlock it; the app asks the Keychain again each second. The Keychain keeps the item when the app
is deleted, so a reinstall finds the old key and no data.

When either database does not open with the key, the page deletes all its data and opens both empty.
That happens after a restore or a transfer onto another phone, and after a sign-out whose delete
failed. The PXE then syncs from the chain again at sign-in, the page finds the account's links again
from its master key, and it scans the transfers again. What the user added by hand is lost: the
contacts, as in a new browser. Théo accepted that loss on 2026-11-16.

A sign-out, and another account's sign-in, has the app forget the key before the page deletes the
data. A delete that fails or stops halfway then leaves only ciphertext, which the next boot deletes,
so the sign-out reports a failure only when the delete failed and the key stayed. A page with no app
to give it a key keeps its data in the clear on the sandbox, and refuses to boot on any other
network (`config.invalid`).

`pnpm test:browser` in `packages/mobile-engine` runs the databases in Chromium: ciphertext on disk,
a typed failure under the wrong key, the delete and fresh start, and the sign-out.
`pnpm test:browser:webkit` adds WebKit, which needs `npx playwright install --with-deps webkit`
first.

On 2026-11-18 the encryption passed its checks on Théo's iPhone 16 Pro and Pixel 7a, with staging
builds. On each phone, a fresh install signed in and paid, and neither store's files on disk had a
SQLite header or held the name of a contact added for the check. A log out and back in left none of
the old data. An update over a build that kept the databases in the clear deleted them, and the page
opened encrypted ones. A restore or transfer onto another phone, and an update from one encrypted
build over another, have not run, at Théo's word. [The Android app](./android.md#where-keys-rest)
has the Pixel's details.

The kept account ([Opening without the passkey](#opening-without-the-passkey)) holds the master key,
which the databases' contents do not need to open: the key derives the account's viewing keys, its
links' keys and its stealth key. On iOS it is a Keychain item with `WhenPasscodeSetThisDeviceOnly`
and `.biometryCurrentSet`, which opens on this phone alone, for the faces and fingers enrolled when
it was kept. Android seals it under a Keystore key pair that never leaves the phone and opens only
after a strong fingerprint or face check, while the phone is unlocked. For the one reload a key's
add makes, the native host also holds the record in memory until the next page takes it
([A later key's add](#a-later-keys-add)).

Outside the two databases, a backup holds three things in the clear: the @tag of each account used
on the phone and the credential IDs of its passkeys, with which one is a backup, in `UserDefaults`
([Signing in](#signing-in)), and the Hide balances setting, in the page's local storage
(`src/platform/prefs.ts`). None of them reads a balance or moves money. The @tag is the name people
pay, and a credential ID only tells iOS which passkey to offer. So whoever reads the backup learns
that the phone's owner uses zk.money, and under which @tags, until the welcome removes one. Under
iCloud's standard data protection Apple holds the backup's keys, and Advanced Data Protection
encrypts the backup end to end. The prover's inputs and its CRS sit in the app's temporary and
caches folders, which iOS leaves out of backups.

So the app signs in on mainnet as on dev, through the phone's passkey sheet
(`src/logic/passkey/passkey.ts`). A recorded answer never opens mainnet, because it holds the PRF
outputs that derive the account's master key.

## Leaving the app

iOS suspends an app soon after it leaves the foreground, and the web view with it. Work in the page
stops there and goes on when the app returns, unless iOS ends the app first, which loses it. A
payment is safe once the node has its transaction: the chain finishes it with no app running.

- **The app tells the page where it is.** `AppLifecycle.swift` calls the page's
  `zkmEngine.lifecycle` with `background` when the app enters the background, and with `foreground`
  when it returns. A page that loads hears where the app is with its first state. In the background
  the page's Tasks and Queries pause, as the web wallet's do in a hidden tab, so they spend none of
  the app's background time. On return each runs at once, and the page wakes every other poll that
  waits on its pace (`Pace.wake`).
- **The page asks for time.** `backgroundWork`, in `src/app/lifecycle.ts`, runs the page's long
  work. It posts `{ kind: "work", body: "start" }` when the first piece starts and `"end"` when the
  last settles, and Swift holds a `UIApplication` background task in between. A payment holds it
  from the request until the node has its transaction, not until the block. Its **Operation** holds
  the transaction's hash sooner, from just before the upload, so the page waits for the node's own
  answer to that hash (`heardNode` in `src/app/sendTurns.ts`). A payment the node refused, or gave
  no answer for, holds the time until its flow has asked the node whether it has the transaction,
  and ends. The page's background tasks wait as long, so none of their uploads slows the payment's.
  If iOS ends the app before the node has the transaction, it is lost and the **Operation** fails. A
  request link's first hand-out holds the time for the publish it starts, only until that
  **Operation** holds the hash, or ends before it. A new split holds it for its link's publish too.
  Add money holds it for its whole wait for a deposit address, until the announcement lands or the
  wait ends in an error ([The balance](#the-balance)). A native proof holds a task of its own in
  Swift.
- **The time is short.** iOS gives about 30 seconds once the app leaves the foreground. That covers
  a short trip out of the app, not a bb.js proof or a slow node, so before iOS 26 the person still
  needs to keep the app open.
- **On iOS 26 and later a payment runs on, and shows in the Dynamic Island.** While a payment runs,
  the app tells the native module what iOS's Live Activity says of it: the work, which for a send
  names its amount and payee as the pay sheet does, "Sending $25.00 to @leo", for a withdrawal its
  amount and the wallet it pays, as the payment notice names it: a saved wallet's name, "Withdrawing
  $25.00 to Savings", else its short address, "Withdrawing $25.00 to 0x1234…5678", for a paylink its
  amount, "Creating a $25.00 paylink", and otherwise the work alone, such as "Claiming a paylink",
  and its step, as the pay sheet says it, with how many of its two steps, proving and sending, are
  done, and then whether the payment was sent or failed (`liveNotificationCopy` in
  `src/logic/payment/liveNotificationCopy.ts`). Preparing and the passkey run with the app in front,
  so they count as the start of proving (Niall, 2026-12-02). The Lock Screen shows the words to
  anyone, a send's amount and payee and a withdrawal's amount and wallet included (Niall,
  2026-12-02). With the page's work held and those words, and the app in front, `AppLifecycle.swift`
  asks iOS once per payment to hold the work as a continued processing task too
  (`BackgroundTask.swift`). iOS keeps the app running for it once the person leaves, and shows the
  words and a progress bar in the Dynamic Island and on the Lock Screen, where the person can stop
  it. iOS ends a task whose bar stands still first, and offers to stop it, so within a step the bar
  creeps on each second toward the next step's mark without reaching it, and keeps the last 600
  units of each step for one each second, so it moves for at least 10 minutes: waiting for the last
  payment to land can take minutes. The app learns how long each step of each kind of payment takes
  on this phone, with the app in front and away, and how many proof steps the native prover streams
  in it (`workPace.ts` in `src/logic/payment/`). It times each step by the payment's own clock, its
  `since`, which the progress ring below also fills from, from the step's last beat to the next
  step, and reads React Native's `AppState`. So proving counts from Making your payment private:
  preparing and the passkey wait on the network and the person, and hears each proof step from the
  native module's `onProvedPart`. After each step, the step's time moves 30% of the way to what it
  took, from a seed until then: about twice what an iPhone 17 Pro took on 2026-12-03 in front, 14
  seconds to prove a send and 18 for the rest, and 35 seconds to prove away, where the native prover
  ran 5 to 10 times slower (Niall, 2026-12-03). A step that moved away teaches its time away from
  what was left of it: the share it covered in front at its usual pace, and the rest away, when at
  least half was left. A step that failed, one that moved away after it covered more than half in
  front, and a step longer than 5 minutes teach no time. The phone keeps only the times it learned,
  so a later release's seeds still reach it. A step that finished before a failure keeps what it
  taught. The pace is kept as JSON in the native module's defaults. From it the app draws the bar
  (`workBar`), which goes with the words to `BackgroundTask.swift` and to Android's `WorkBar.kt`, so
  both phones move the same bar. Each step is as wide on the bar as it takes in front, and the creep
  covers 90% of it by the time it takes in front or away, wherever the app is now. Preparing and the
  passkey creep through the first tenth of proving's width only (`waiting` in the words), so proving
  keeps the rest. While proving, each proof step moves the bar to its share of the step. The `work`
  log says how long each step took and how many proof steps it streamed. A build with
  `EXPO_PUBLIC_PAYMENT_PROGRESS=true` also shows a proving payment's progress on the payment notice,
  as a ring that fills in the spinner's place (`progressOf`): 90% by the steps' times in front, then
  ever slower, up to 95%, so it never shows full while the payment runs. Once the app went to the
  background during proving, the notice shows the spinner again until the payment ends. The app says
  a payment is still sending until the page gives its background time back, whatever its
  **Operation** says (`heldPayment`), so the task keeps the app running through the upload. The task
  ends when the app says the payment was sent, with its bar full, or failed, with its bar where it
  stood, and its last words say so, "Sent" or "Failed", as Activity says it. Each step the app
  describes, the task's start and end, the end of the page's work and each Store post the page makes
  while the app is away go to the device log under the app's bundle id with the category `work`, in
  Release too: steps and outcomes only, never the words. Its lines are in `WorkLogCopy.swift`. A
  page that loads again ends it as failed, and so does the page's work ending with no word from the
  app within 10 seconds. Each task has its own identifier under `<bundle id>.work.*`, which
  `BGTaskSchedulerPermittedIdentifiers` in `app.config.ts` permits. The app also declares the
  `processing` background mode, though Apple's guide and the iOS 27 SDK's headers ask it only of
  `BGProcessingTask`: it goes once a phone shows the task starts without it, since App Review may
  ask what it is for. iOS may refuse the task, as when too many run: the background task holds the
  work then, as before iOS 26. While the continued task runs, a background task whose time runs out
  ends without telling the page. On 2026-12-02, on Niall's iPhone, the task did not decide it. One
  withdrawal under the task went to the network only once the app returned, with the Live Activity
  on Proving privately until then. A later one moved on in the Live Activity and sent while the app
  was away. The task keeps the app's process running, not the web view's, and what lets the page run
  on some trips and not others is unknown. The `work` log can tell, since it records each Store post
  the page makes while the app is away. The proof is native, so Swift knows when it ends even while
  the page is suspended: when it ends with the app away and no step follows within 10 seconds, the
  Live Activity says "Open zk.money to finish" in place of the step (`AppLifecycle.proofEnded`,
  Niall, 2026-12-02). The page then sends once the person opens the app. While the app is away and a
  payment runs, Swift also asks the page to answer, and when it stays silent for 15 seconds, the
  Live Activity says the same (`AppLifecycle.watchPage`): WebKit has suspended the web view, so
  nothing runs until the person returns. On 2026-12-02 on Niall's iPhone, a send stood on "Proving
  privately…" for 2 minutes under both Live Activities, with neither saying to open the app, and
  sent once he did. Settings shows a Live Activities switch under Notifications, which says whether
  iOS lets the app show Live Activities and opens the app's page in iOS Settings, where only the
  person changes it. Whether that setting also hides the continued processing task's own Live
  Activity is untested.
- **The app's own Live Activity shows the payment when iOS's card does not, in zk.money's design.**
  iOS draws the continued processing task's Live Activity itself, and no app can restyle it or hide
  it. So the app starts one of its own from the same words
  (`src/logic/payment/liveActivityWidget.ts`), and ends it once the native module says iOS holds the
  payment as that task (`onWorkHeld`), so the phone shows one card (Niall, 2026-12-03). It shows
  before iOS 26, and when iOS refused the task. When iOS ends that task first, or the person stops
  it, the native module says iOS no longer holds the payment, and the app's own activity starts
  again at the next step the app describes with the app in front, since iOS starts a Live Activity
  only for an app in front (Niall, 2026-12-03). Its layout is
  `src/views/LiveActivityWidget/LiveActivityWidget.tsx`, which expo-widgets runs in the widget
  extension's own JavaScript runtime: the app icon, which `plugins/withLiveActivityIcon.js` copies
  into the extension, the words, how long the payment has run, a ring in the island, and a bar of
  the two steps. It starts with the payment's first words, which come while the app is in front, as
  iOS requires, and tries again at each new step while iOS refuses it, as it does while Live
  Activities are off. The app tells it every 10 seconds that its words hold for 20 more, so once iOS
  suspends the app it turns to "Open zk.money to finish" by itself, with an amber "!". When no step
  follows the native proof, or the page stops answering (above), the native module tells the app
  (`onWorkStalled`), and it says the same at once, until the next step. It ends when the native
  module says the work it follows ended (`onWorkEnded`), as the continued processing task does, and
  also before iOS 26 or when iOS refused the task, so the two cards always agree on how a payment
  ended: "Sent" once the app said so, and "Failed" when the app said it failed, or the payment went
  with no outcome, or the page's work ended or the page loaded again with no word from the app
  (Niall, 2026-12-02). A payment that ends while the person is away keeps its activity running for 5
  seconds to say how in the Dynamic Island, which iOS empties once an activity ends, and then shows
  how on the Lock Screen for a minute, as Android's notification does (Niall, 2026-12-02). The
  native module holds background time for those seconds, so iOS does not suspend the app first
  (`AppLifecycle.endedHeld`). In front it ends at once, and an activity that a previous run of the
  app left ends when the app starts. A device build needs the extension's bundle id,
  `<bundle id>.ExpoWidgetsTarget`, and the App Group `group.<bundle id>`, which the extension reads
  the layout from, provisioned through EAS; without the App Group it draws nothing. It has run only
  on a cloud iPhone 18 Pro with iOS 27, from a screenshot harness. There it went stale only when an
  update arrived already stale, so whether it turns by itself once the 20 seconds pass needs a real
  iPhone.
- **When the time runs out**, iOS calls the task's expiration handler. Swift ends the task and calls
  `lifecycle` with `expired`, which the page hears when it next runs. When iOS ends the continued
  processing task first, or the person stops it, the page hears `expired` once the background task's
  time has run out too, so it hears it once. The page marks a payment that was running as
  interrupted, and aborts the `expired` signal `backgroundWork` gave each piece of work, so a record
  of that work can say so. The work goes on if the app returns.
- **The state says what runs.** `EngineState.busy` lists the work that needs the app open, such as
  `send`, `createPaylink`, `shareRequestLink` or `depositAddress`, and `interrupted` once iOS ended
  its time while a payment ran. Other work never sets it, so the app doesn't say a payment paused
  when none did. `interrupted` stays until the node has the payment, or it failed, and Android sets
  it too when its service's time runs out. The app asks nobody to keep it open while a payment runs:
  the pay sheet and the payment notice draw only `interrupted`, as a line that the payment paused
  while the app was in the background and goes on now that it is open. The leave notice that would
  ask, #4146 on iPhone and #4149 on Android, is parked until the core works on both platforms.
- **The page listens to the app, not to `visibilitychange`.** By WebKit's source, a web view in a
  window is visible only while its app is out of the background, so the page's own
  `visibilitychange` should follow the app. Nobody has watched it on a phone, and the event can come
  after iOS has suspended the page, so the app tells the page instead.
- **The web view's process is WebKit's to run.** A native proof runs in the app's process, which the
  background task keeps running. Proving with bb.js, and sending, run in the web view's process. By
  WebKit's source, WebKit keeps that process running while a request from the app is in flight,
  which a payment is, and asks iOS for the app's background time itself. But it suspends the page 15
  seconds before iOS's limit on the app runs out (`ProcessStateMonitor`), and no setting changes
  that. So of the usual 30 seconds the page runs for about 15, and a proof that ends later waits for
  the app to return before the page sends it. Théo's iPhone 16 Pro logged this on 2026-12-29. WebKit
  then also forgets the requests in flight, so on the next trip out of the app it suspends the page
  at once, whatever runs. So as the app leaves, `AppLifecycle.swift` calls the page's
  `zkmEngine.stay`, which answers once no work of the page's holds background time. WebKit counts
  the call as a new request in flight, as long as it starts before the app is in the background. By
  the same source, the page runs on while iOS sets the app no limit. Whether a continued processing
  task lifts it has not been watched on a phone.

On 2026-11-17, a release build on Théo's iPhone 16 Pro passed three trips out of the app: a payment
with 5 to 10 seconds away, a payment with about a minute away, past the 30 seconds, and an idle
minute away. Only the outcomes were seen: the page's `busy` state and the prover's log lines were
not.

On 2026-12-29, staging builds on a cloud iPhone 18 Pro and a cloud Pixel 7, both virtual, sent a
deposit address's announcement while the app was away, on six trips of 9 to 70 seconds. An iOS 26
simulator ran one trip of 45 seconds twice, with the announcement slowed so it could not finish
before the app left. With the background time it was sent and landed while the app was away, and
without it, only once the app returned.

The same day, Théo left Add money on his iPhone 16 Pro for just under two minutes during the proof,
and came back to an error: the wait then counted time away toward its two minutes. With time away
left out, an iOS 26 simulator made the same trip and ended on the address, its page and app
suspended when the phone's were. So it did when the attempt was cut while away: its requests
refused, its proof lost, its transaction kept from the node, or the node's reply lost. Each time the
chain held one announcement. When the page's process ended, the person had to log in again, and Add
money then asked again and showed an address.

Théo ran that version on his iPhone the same day. No trip ended in an error, but after some quick
trips he waited about half a minute with the app open. An earlier trip had lasted long enough for
WebKit to suspend the page, and the page gave its background time back just as the upload to the
node began. So iOS suspended the app 1.3 seconds after he left, and the page sent the transaction
again once he was back. An iOS 26 simulator then replayed those trips over a slow link, 33 seconds
away and then 14 seconds just after the proof, with its processes suspended when WebKit's log and
iOS's limits said. With the time held until the announcement lands and `zkmEngine.stay` on each
trip, the upload finished while the app was away, and the address showed 13 seconds after the last
return. Without them it took 40. No real phone has run this version.

Android does the same in `AppLifecycle.kt`, with a foreground service in place of the background
task. Android gives that service about 3 minutes once the app leaves, and a Pixel 7a has run it
([the Android app](./android.md#leaving-the-app)).

## Settings

Settings opens from the menu, over the open tab (`src/views/SettingsScreen/SettingsScreen.tsx`). Its
head shows the account's avatar and its @tag, without the domain. Three groups follow:

- **Appearance**: Theme, which is System, Light or Dark. System follows the phone, as the app did
  before Settings, and is the choice of a phone that kept none. Every page draws Film, a still grain
  over the page and over the top bar once the page scrolls (`Backdrop` in the design system). Tiles,
  controls, menus and sheets stay flat, in colors set against the grain's average (design-core's
  `surface-*-film` tokens).
- **Privacy**: Hide balance, the same choice as the eye beside Wallet's balance, and Share usage
  data, the web wallet's analytics consent, both of which the page keeps in its settings. Usage data
  is off until the person turns it on. Wallet asks once, as the web wallet asks after onboarding:
  when an account is signed in on a phone that never answered, outside the demo, and not while a
  sign-in or a payment runs (`src/logic/consent/consent.ts`). Either answer, and swiping the sheet
  away, which declines, ends the ask. Then Unlock with Face ID (Unlock with Touch ID, or Unlock with
  fingerprint or face on Android), on by default
  ([Opening without the passkey](#opening-without-the-passkey)). Off, the phone keeps no key that
  opens the account, and each launch asks for the passkey. The page keeps the choice in its settings
  as `biometricUnlock`, deletes the kept key when it turns off, and hands the open account's key to
  the app again when it turns on. The line under it says that it opens the wallet without the
  passkey and that sending money still asks for it. On a phone with none set up, the switch is off
  and disabled, and the line says to set one up in the phone's settings. A phone with no such sensor
  shows no switch.
- **About**: the network the page's state names; the version, which is the app's version and build
  number from its bundle (`CFBundleShortVersionString` and `CFBundleVersion` on iOS, the package's
  `versionName` and `longVersionCode` on Android) and the time the wallet page was built; FAQs,
  Follow us on X, Terms and Conditions, and Privacy Policy, which open in the browser. The way-in
  sheet links the same Terms and Privacy Policy (`src/logic/legal/legal.ts`).

The phone keeps the theme as a JSON object, beside the remembered account: iOS in `UserDefaults`
under `money.zk.wallet.appearance`, and Android in the module's `SharedPreferences` under
`appearance` (`AppearanceChoice.swift`, `AppearanceChoice.kt`). The app reads it at once and shows
it before its first frame through React Native's `Appearance.setColorScheme`, which restyles the
whole app at once, status bar included (`src/logic/appearance/appearance.ts`). A pick shows at once
and outlives a relaunch. The app reads only the theme: a `background` field that an earlier build
kept beside it is ignored, and the next pick writes the theme alone.

A launch takes the theme before React Native draws. On iOS the module sets the window's style as
React Native makes its root view (`AppearanceAppDelegateSubscriber.swift`), so the held launch
screen already shows in it. On Android the activity takes AppCompat's night mode before its
`onCreate` (`LaunchScreen.kt`), and from Android 12 the app's night mode through `UiModeManager`,
which the system's splash screen takes from the next launch on.

The launch screen is one flat color per theme, design-core's `surface-launch`: #1C1C1E dark and
#FCFCFC light, which iOS's storyboard and Android's splash both read from
`assets/LaunchBackground.colorset`. It sits close to Film's page in each theme, so the step to
Wallet stays small.

## Usage data and error reports

The page sends the web wallet's usage data and error reports through the web wallet's own sender,
front-core's `Usage` (`engine/telemetry/usage.ts`), which it builds in `src/platform/usage.ts`. The
events are the web wallet's: the events the person agreed to share, the signup events that carry no
identifier, the paylink events and the daily wallet-opened ping. The shared flows and **Tasks** send
most of them, `onboarding_tag_claimed` included, and the page reports the registration deposit's
steps (`registration_deposit_shown`, `_funded`, `_swept` and `registration_lapsed`) from the
**Session**'s registration changes, as the web wallet does. The app's sign-up runs in the page's
`signUp`, not in wallet-features' sign-up flow, so the page sends the web's sign-up steps itself:
`onboarding_started` at the first Create an account (the app's `signUpOffered`, once per page), then
for each try `onboarding_create_attempted`, `onboarding_tag_drawn`, `onboarding_account_created`,
each `onboarding_oxide_stage` of the claim, `onboarding_completed` and `wallet_entered`, or
`onboarding_failed` with the step the try failed at. As on the web, a closed passkey sheet and a
passkey's own failure send no `onboarding_failed`, except iOS's refusal for an unverified passkey
domain, which sends it with the code `passkey_unverified`. A log in iOS refused that way sends the
web's `login_failed` with that code (`reportPasskeyUnverified`), the only `login_failed` the app
sends. The app sends no `onboarding_handle_checked` or `name_route_chosen`, since it offers no
choice of @tag. The page sends the web's `pxe_boot_completed` once its wallet first boots, with
`duration_ms` and `attempts` but without the web's `cross_origin_isolated` and
`hardware_concurrency`, which describe the browser's prover. It sends `withdraw_opened` with
`method: "picker"` each time the app's Withdraw page opens (the app's `withdrawOpened`), and
`withdraw_confirmed` and `withdraw_submitted` around a withdrawal's send, as the web's withdraw
screen does (`reportedWithdrawal`, in `src/app/withdraw.ts`). The shared `withdrawReports` **Task**
sends the rest of the withdraw funnel, and the shared `moveReports` **Task** sends
`savings_move_completed` once for each Savings move this phone built that lands. The page adds no
event of its own.

- **What each names.** Every event and report names the platform, `ios` or `android`, and the app's
  version and build as `version+build`, such as `0.1.1+202611271002`. The page asks the app for them
  as it opens, with its `app` message ([The bridge](#the-bridge)). A page the app does not answer,
  such as one in a plain browser, sends nothing.
- **Where they go.** To the wallet proxy of the build's tier: `/svc/usage` on `wallet.dev.zk.money`
  for the staging build, which runs on dev, and on `wallet.zk.money` for production. The proxy adds
  zkmoney-api's key, so the page holds none. The EAS workflow names the proxy
  (`VITE_ZKMONEY_API_URL`) and its tier (`VITE_METRICS_ENVIRONMENT`), and the build refuses another
  tier's proxy, or a relative one, through `@obsidion/metrics-policy`. A build without a proxy, such
  as a local one, sends nothing.
- **From the page's own origin.** The page posts from `zkm-engine://app` on iOS and
  `https://appassets.androidplatform.net` on Android, so its JSON goes as `text/plain`, which never
  preflights: the proxy answers POST alone. The proxy names those two origins in its answer, so the
  page can read whether a report arrived.
- **Consent.** Usage data waits for the person's yes, which the page keeps in its settings as
  `analyticsConsent` ([Settings](#settings)). The signup events carry no identifier and go without
  it, as on the web wallet. A report goes when the person taps Report, whatever they chose, a
  crash's `reportCrash` included. `reportPageLoss` goes only with their yes, since nobody tapped
  Report: it carries how many pages were lost in a row, and no account detail. So does the report of
  a passkey iOS refused for an unverified domain, once a page, with no account detail.
- **Reports.** A fault the app hears, from the boot, a payment or a request, carries a `report` id.
  `sendReport` sends that failure, with the stack frames of the page's own scripts and the step it
  failed in, under the words the app showed. The page holds its newest 20 faults. A cancelled step,
  a passkey refusal and an unreachable network carry no id, and neither does a sign-out's failure,
  since the page reloads after it.
- **A crash.** `reportCrash` sends a screen of the app that threw while it rendered, under the words
  the app showed: the error's name and message, without its stack ([A blocked app](#a-blocked-app)).
- **Not covered.** A payment the chain dropped after it was sent offers no Report, as on the web
  wallet, and a crash of the app's native code reaches no one: the app has no native crash reporter.
  Neither does an error the app's JavaScript throws outside a render, such as in a tap's handler.

## The demo

App Review has to walk the app without an account, a passkey or funds, so every build carries a
demo: a sample account served from the app's memory (`packages/mobile/src/logic/demo/`). It is a
second `EngineClient`, `createDemoEngineClient`, which answers every request the screens make, so
each screen runs on it unchanged.

- **Opening it.** While nobody is signed in and no sign-in runs, press and hold the welcome's title
  for 2 seconds, then let go: the first run's Money that moves privately, Welcome back or Choose an
  account. The way-in sheets that rise over the welcome hold the same way on their title, No wallet
  for this passkey and Android's No zk.money passkey on this phone among them, so a reviewer who
  tapped Log in first still finds it (`src/views/DemoHold/DemoHold.tsx`). So does the title of the
  screen that blocks the app while the boot fails, which stands in for the welcome
  ([A blocked app](#a-blocked-app)). The phone taps once when the hold registers, and the demo opens
  as the finger lifts, because a screen taken down under a touch leaves iOS to drop the next tap.
  Nothing on screen shows the hold, so the App Review notes and Play's App access answer describe
  it. `DEMO_ENTRY` in `demoEntry.ts` picks the gesture, and `{ kind: "link" }` swaps it for a Try
  the demo link. A signed-in account, or a sign-in on its way, never reaches it (`offersDemo`). It
  asks the page nothing more, though the welcome takes the hold only once the page's first state has
  named its network.
- **Leaving it.** Leave the demo is in the menu, in place of Log out. `App.tsx` drops the demo's
  client, and Root starts again on the wallet page. It shows the welcome and waits for a tap, rather
  than asking the remembered account's passkey by itself. A relaunch also starts outside the demo.
- **What says it's a demo.** A Demo pill at the top of every page, a notice on Wallet, the pay
  sheet's pill and note, the simulated passkey step ("In the real app, your passkey approves this"),
  and the notes on a demo paylink and request link and the text they share, a paylink shared again
  from Wallet, Activity or its detail sheet included. Settings' Network reads Demo.
- **What it can't reach.** The demo's client takes no native module, so it can't ask for a passkey
  or a signature, touch the phone's storage or reach the network. Its payments run on timers, and
  payments to @unlucky-lou fail on purpose. Its links point at `demo.invalid`, which resolves
  nowhere, and carry no name or address. Settings changes the look in memory alone, and the phone's
  own look returns on leaving. The phone's remembered accounts stay as they were.
  `demoEngine.test.ts` and `demoEntry.test.ts` check each of these.
- **The real page still boots** at launch, as it does for anyone who opens the app. It holds no
  account while the demo runs, and the demo sends it nothing.

## Links

A paylink, request link, split link, pay link or connect link that a person taps on a phone opens
the app, whether it was running or not, on the two hosts each build names
([The production build's settings](#the-production-builds-settings)). iOS calls these universal
links, and Android calls them app links ([the Android app](./android.md#links)). A paylink's
fragment is a bearer secret, so the link goes from native code to the page and never through the
app's JavaScript:

1. **Native code receives it.** `UniversalLinkSubscriber` hears it from the app delegate
   (`modules/wallet-engine/ios/UniversalLinks.swift`), to which Expo's scene delegate hands both a
   cold start's link and a running app's. It keeps only an https link on `zk.money` or a subdomain,
   holds it in `LinkInbox.swift`, and emits `onLink`, which carries nothing.
2. **The page reads it.** When a link arrives, and whenever the page has loaded, the app calls
   `WalletLinks.open()` (`src/logic/links/opened.ts`). The module hands the link to the page's
   `openLink` through the request path the app's other requests use, and resolves with the page's
   reply: a paylink's id, a payee's @tag, or the link's kind. A link that cold-starts the app waits
   for the page this way. Should a newer link arrive while the page reads one, the module resolves
   with nothing for the older one, and the app asks again for the newer.
3. **The app follows the reply.** A paylink opens the claim sheet on its id, a request link its own
   sheet ([Paying a request link](#paying-a-request-link), `src/logic/links/links.ts`), and a split
   link its own ([Paying a split link](#paying-a-split-link)). A pay link with no request in it
   opens Send on its @tag once an account is signed in, as a scanned one does. A connect link shows
   the scanner's words for a code the app can't finish yet, with Open in browser
   (`src/views/LinkSheet/`). Any other link goes to the browser. Since the phone holds only the
   newest link, a newer link of any kind closes the sheet of the one before.
4. **The phone keeps the link until the app is done with it.** The inbox holds the link that arrived
   last until the page answers it, then the link the page answered until the person closes what it
   opened, its claim settles or the browser takes it (`done()` and `openInBrowser()`). So a page
   that iOS reloads after it ended the web view's process gets the link again, under a new id, and a
   page that can't answer leaves the link held for its next load.
5. **The browser.** `openInBrowser()` opens the link in Safari with `UIApplication.shared.open`.
   Should iOS hand the same link back within five seconds, the app drops it, so a bounce can't loop.
   Whether iOS opens an app's own universal link in Safari or in the app has not been seen on a
   phone.

- **Nothing logs a link.** No native code logs the URL. React Native's `Linking` also hears the link
  on iOS, and nothing in the app reads it there: `opened.test.ts` fails on code that does. On
  Android the module takes the link out of the intent before React Native reads it.
- **The demo holds a link.** While the demo runs, a link waits on the phone, and opens once the demo
  ends. So does a link whose reply comes back after the demo started.
- **Where iOS keeps a link in the browser.** iOS opens the app only for a link the person taps. A
  URL typed or pasted into Safari stays in Safari, and so does a link tapped on a page of the same
  host, such as a `wallet.zk.money` link on a `wallet.zk.money` page. A person who went back to
  Safari from the app, through the host's name at the top of the screen, keeps that host's links in
  Safari until they press and hold one and choose to open it in the app. Chrome on iPhone usually
  opens a link in itself.

`LinkInbox` has Swift tests, which `pnpm test:swift` runs, and Android's has JVM tests
([the Android app](./android.md#links)).

## The production build's settings

`packages/mobile/app.config.ts` holds what App Store Connect checks on each upload. `ios/` is
generated from it, so `expo prebuild` runs again after any change.

- **Two builds.** `APP_VARIANT` picks one when `ios/` or `android/` is generated, and EAS's build
  profiles of the same names set it. `production` is the App Store build, `money.zk.mobile`, on
  production's passkey domain. `staging`, the default, is `money.zk.mobile.staging` on dev's, since
  the staging build runs on the dev tier, the Aztec testnet and Sepolia. Both show the name zk.money
  on the home screen and in search, and staging's icon has an amber STAGING band across it (`icons`
  in `app.config.ts`), so the two look different on one phone. The IDs differ on both platforms, so
  both install on one phone, and App Store Connect takes only the production build under the store
  record.
- **Features by build.** `features` in each variant turns a feature on for that build only, and the
  app reads it once at start through `extra.features` (`src/logic/features/features.ts`). Nothing
  turns one on at run time. A feature that should not reach the store build yet is on in `staging`
  and off in `production`, where the app stays as it was. There are two: `multiPasskey`, the
  multi-passkey flow below, and `splitBill`, splitting a bill and paying a split link. `searchDock`,
  the search dock in place of the tab bar and the top bar's search, is on in both builds (Théo,
  2026-12-19). `test/release.test.ts` checks each EAS profile's value.
- **The multi-passkey flow is staging's alone.** Each variant's `features` in `app.config.ts` turn a
  feature on in its build, and `multiPasskey` is on for `staging` and off for `production` (Théo,
  2026-12-16). `App.tsx` reads them from `expo-constants` (`src/logic/features/features.ts`), so
  nothing turns one on at run time. Without it the app offers no second key, asks the phone for no
  phone key or backup passkey, and shows no Account protection, so no notification opens it.
  Settings names no passkey under the @tag. Settings keeps its Face ID switch and note where they
  were, and Remove keeps its line. `createEngineClient` sends none of the flow's requests, and Log
  in offers no phone key. Production's Face ID words name no payment. The page has its own switch:
  one built for production's passkeys (`VITE_PASSKEY_ENVIRONMENT=production`, `multiPasskeyOf`)
  offers no second key at sign-up, refuses the flow's requests, such as `accountProtection` and
  `phoneKeySignIn`, names no `phoneKeySlot` in a sign-in's reply, and gets no phone key from the
  app. `test/release.test.ts` checks each profile's value.
- **Split bills are staging's alone.** `splitBill` is on for `staging` and off for `production`.
  Production's Android filters name no split page, and a page built for production's passkeys
  (`splitBillOf`) answers a split link `unknown`, which the app hands to the browser, and a scanned
  one `unsupported`. Each host's `apple-app-site-association` names the split pages for both builds,
  so a production iPhone still opens the app on a split link, and the app hands it to Safari. The
  app reads the feature to show Receive's and Request link's Split a bill, and production's page
  lists each share of a split as its own request. `test/release.test.ts` checks that each variant's
  page and filters agree.
- **Version and build number.** `version` is the version the store shows, raised by hand for each
  store release: 0.1.0 for the first, as the team chose on 2026-12-04, and 0.1.1 since 2026-12-09.
  `ios.buildNumber` is the minute, in UTC, of the `expo prebuild` that wrote `ios/`, as
  `YYYYMMDDHHMM`. App Store Connect refuses a build number it already has for a version, so each
  upload comes from its own `expo prebuild --clean`, and two prebuilds a minute or more apart never
  collide. `android.versionCode` is the same minute counted from 1970, because Google Play caps it
  at 2,100,000,000 ([Google Play](./android.md#google-play)). An EAS build runs that prebuild on its
  build machine, so it takes the same numbers ([Releasing the app](#releasing-the-app)).
- **No custom URL scheme.** Expo adds the bundle ID as one to every build. `ios.infoPlist` sets
  `CFBundleURLTypes` to an empty list, which keeps Expo's out of the Info.plist: a paylink's
  fragment is a bearer secret, and any app can claim a custom scheme ([Links](#links)). The config
  names no `scheme`, so Android's manifest holds none either
  ([the Android app](./android.md#links)).
- **Universal links.** `ios.associatedDomains` names `applinks:` for the build's apex and wallet
  host beside its `webcredentials:`: `zk.money` and `wallet.zk.money` for `production`,
  `dev.zk.money` and `wallet.dev.zk.money` for `staging` (`linkHosts` in `app.config.ts`). Each
  host's `apple-app-site-association` lists the build's app ID for the pages a link opens on: `/p`,
  `/r`, `/s`, `/connect` and `/pay/<tag>` on the apex, and `/link`, `/p`, `/request`, `/r`,
  `/split`, `/s`, `/connect` and `/pay/<tag>` on the wallet host. `/claim` stays in the browser.
  EAS's capability sync turns on Associated Domains for each bundle ID, which `webcredentials:`
  already needs. `test/release.test.ts` checks each EAS profile's hosts.
- **Export compliance.** `ios.config.usesNonExemptEncryption` writes `ITSAppUsesNonExemptEncryption`
  as false, so an upload does not ask the encryption questions each time and App Store Connect
  expects no export documentation. The team chose false on 2026-11-18. The page does encrypt and
  decrypt notes with AES-128 in barretenberg's WebAssembly (`Aes128` in `@aztec/foundation`, and the
  Oxide token's note delivery), so a later change to the classification changes this one value.
- **App icon.** `assets/brand-tile.svg` is the web wallet's brand tile, its text outlined, and
  `scripts/brand-assets.mjs` renders every icon and store graphic from it (`pnpm brand:render`). The
  script also writes `assets/brand-assets.json`, the hashes of the master, itself and each image,
  and `pnpm test` fails when one of them changed since the last render. iOS takes `assets/icon.png`,
  the tile full bleed and opaque, with a dark icon on a clear background and a tinted icon in grays,
  as Apple asks. Android's adaptive icon has the tile's color and glow as its background layer, and
  the text alone as its foreground and monochrome layers, inside the 66 dp safe zone. The Play
  listing's 512 icon and 1024 by 500 feature graphic are in `store/`, which no build reads. The
  staging build's icons, in `assets/staging/`, are the same art with an amber STAGING band under the
  mark, from `assets/staging/staging-band.svg`. The band and its label stay in the tinted and
  monochrome icons, so the two builds still look different when the system drops the colors. On
  Android the band is in the background layer and its label in the foreground's safe zone.
- **Launch screen.** Both platforms show the brand tile, 120 points across, in the middle of the
  page color until the app's first frame: `#FDFDFD` in light mode and `#1E1E1E` in dark, the app's
  own page colors, so the first frame draws on the same color, from
  `assets/LaunchBackground.colorset`. A config plugin, `plugins/withLaunchScreen.js`, installs it.
  On iOS it copies `assets/LaunchScreen.storyboard` over the storyboard of Expo's template, and the
  tile's image set beside the color. On Android it gives the launch theme Android 12's splash screen
  through AndroidX's `Theme.SplashScreen`, which draws the same before Android 12, with the color
  and `assets/splash-icon.png`.
  - **Held until the app's first content.** Each system takes its launch screen down at the app's
    first window frame, before React Native has drawn anything, which showed as a fade toward black
    on iOS and a plain page on Android. So the wallet module keeps it up. On iOS the storyboard's
    view stays over the root view as React Native's loading view (`LaunchScreen.swift`). On Android
    `MainActivity` holds the splash screen on each start of the activity, a warm one included
    (`LaunchScreen.kt`), and the plugin fails the prebuild when Expo's template changes where that
    call goes. Each lets go when React Native mounts a root view's first content, which it marks on
    the main thread before that frame draws (`RCTContentDidAppearNotification` on iOS, the
    `CONTENT_APPEARED` marker on Android), and 5 seconds after the start when none comes
    (`LaunchHold`, the same on each platform). `App.tsx` gives `SafeAreaProvider` the window's
    insets up front, so that first content is the whole page, not an empty provider waiting for its
    insets. When that content comes within iOS's own launch transition, iOS dissolves the tile into
    it over about a quarter of a second; Android cuts straight to it.
  - **Not `expo-splash-screen`.** Its plugin also writes the iOS storyboard, and its Android hold
    covers only the process's first start, so a warm start would show the plain page again.
- **Privacy manifests.** Apple asks each binary that calls a required-reason API to say why
  ([Describing use of required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)),
  and each to declare the data it collects
  ([Describing data use in privacy manifests](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests)).

  - The app's manifest, from `ios.privacyManifests`, declares disk space for `E174.1`:
    `ChonkProver.swift` reads the free space before a low memory proof and refuses one under 1 GiB.
    When `pod install` runs, React Native adds its own entries and those of each pod that ships a
    manifest in its `resource_bundles`.
  - The `WalletEngine` pod ships the same declaration, collected data included, in
    `modules/wallet-engine/ios/PrivacyInfo.xcprivacy`: the pod carries the wallet page that sends
    it.
  - The prover framework carries `packages/mobile-prover/src/PrivacyInfo.xcprivacy`, which declares
    file timestamps for `C617.1`: barretenberg calls `stat` and `fstat` on the cached CRS files in
    the app's caches folder (`get_bn254_crs.cpp`). Its build refuses a slice that imports a
    required-reason C function whose category the manifest does not declare, and `pnpm prover:sync`
    refuses a framework without a manifest ([the native prover](./native-prover.md#build)). It
    declares no collected data: the prover's only request downloads the public CRS.
  - The app tracks nobody. The app's and the pod's manifests declare the data the page's usage data
    and error reports send ([Usage data and error reports](#usage-data-and-error-reports)), none of
    it for tracking:

    | Data type             | Linked | Purposes                     | What it covers                                                                                                                        |
    | --------------------- | ------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
    | `OtherFinancialInfo`  | yes    | Analytics                    | The amount range on some shared events, such as `request_paid`, which carry the analytics id, and on paylink events, which carry none |
    | `CoarseLocation`      | yes    | Analytics                    | The country and first-level region zkmoney-api keeps with each event the person agreed to share, from the wallet proxy's CloudFront   |
    | `DeviceID`            | yes    | Analytics, App Functionality | The analytics id on shared events, which becomes PostHog's `distinct_id`, and the separate report id, which becomes Sentry's user     |
    | `ProductInteraction`  | yes    | Analytics                    | The shared events, the signup events and the paylink events                                                                           |
    | `OtherDiagnosticData` | yes    | Analytics, App Functionality | A shared event's failure code, and a report's title, scrubbed message, error type, stack frames and failed step                       |

    A data type is linked when any of its records carries one of the two per-install ids, because
    Apple counts data tied to a device, and any personal data under privacy law, as linked to the
    person. Théo chose on 2026-12-14 to declare amount ranges linked rather than drop them from
    shared events. The team chose on 2026-11-18 that the page's requests to the node, the L1 RPC and
    the account service count as no collected data, and that still holds. The App Store's App
    Privacy answers and Google Play's Data safety answers must agree with these manifests, so any
    change to what the page sends changes all three.

  - Xcode's privacy report on an archive, and the email Apple sends after an upload, are the checks
    that these declarations are complete. Neither has run.

## Releasing the app

EAS Build makes the release builds, and EAS Submit sends them to the testers.
`packages/mobile/eas.json` has a build profile and a submit profile for each build, `staging` and
`production`, and each build profile sets `APP_VARIANT` to its own name.
[The app's README](../../packages/mobile/README.md#release-a-build-on-eas) has the steps.

- **The page and the prover come from CI.** Git ignores both, and EAS's images cannot build them:
  the page needs the Oxide submodule and the Aztec toolchain, and the prover needs Zig, CMake and,
  for iOS, Xcode's SDK. So `.github/workflows/mobile-eas.yml` builds them from the commit it runs
  on: the page on Linux, the XCFramework on GitHub's `xcode-27` runner with Xcode 27.2, and the
  Android libraries on Linux. Its last job copies them into the app with `pnpm engine:sync` and
  `pnpm prover:sync`, starts the EAS build, and writes the commit and the hashes of the page and of
  each prover slice and library to the run's summary.
- **Each build gets its own page.** The staging page takes the dev web wallet's settings
  (`targets/dev.json`), with no withdrawal screening, as the dev web wallet has none, so a staging
  build passes every address. The production page takes the web wallet's production settings
  ([Build the production version](../../packages/mobile/README.md#build-the-production-version)).
  Each page's node key is the app's own, separate from the web wallet's, in the repository secrets
  `MOBILE_STAGING_NODE_API_KEY` and `MOBILE_PRODUCTION_NODE_API_KEY`. `engine:sync` refuses a page
  whose passkey domain the build does not name, so a staging page never enters a production build.
  Each page's L1 RPC is the app's own too. The staging page's comes from the
  `MOBILE_STAGING_L1_RPC_URL` secret, a Sepolia node whose key allows the app's origins, and the
  production page's from the `MOBILE_PRODUCTION_L1_RPC_URL` secret, a mainnet node that keeps old
  event logs. The workflow refuses to build either page without its L1 RPC.
- **The page's endpoints must answer the app.** The page calls its L1 RPC, node, profile, manifest,
  account service and usage proxy from the app's own origins, which a key that allows only the web
  wallet's origin refuses. On 2026-11-30 both release builds shipped Alchemy keys that answered the
  app with a 403 and no CORS headers, so the app said it couldn't reach the network. So the page job
  ends with `packages/mobile/scripts/check-endpoints.mts`, which sends each endpoint, from both
  origins, the requests the page sends it. Those include an `eth_getLogs` over 10,000 blocks, the
  narrowest range the page's log scans fall back to when an RPC refuses a wider one. The EAS build
  starts only when no check fails
  ([the checks](../../packages/mobile/README.md#check-a-page-before-a-release)). The usage proxy's
  check only warns until production's proxy names the app's origins
  ([#4641](https://github.com/aztec-labs-eng/zkmoney/pull/4641)), since a refused usage event loses
  data but leaves the app working.
- **The prover comes from GitHub's cache while its inputs stay the same.** Each prover job keeps its
  build in GitHub's Actions cache, under a key made from the pin, the prover's scripts and sources
  and, for iOS, the selected Xcode's version and build number. A run whose key matches takes that
  build and skips the compile, and the run's summary names the run that compiled each prover. A hit
  takes each prover job under 20 seconds. A miss compiles from an empty build cache: the Android
  libraries took 82 and 46 minutes in two runs on GitHub's standard Linux runner, so EAS can start
  an hour and a half into the run. A run reads only the caches of its own branch and of `main`, and
  a pull request's run those of its base branch too, so a run elsewhere compiles. GitHub also drops
  an entry that no run has read for seven days, so the first run after a quiet week compiles again,
  as the first run on 2026-11-26 did.
- **What EAS receives.** EAS uploads the repository from its root. `.easignore` replaces every
  `.gitignore` for that upload: it keeps the app, its design system, design-core, the
  wallet-features files the app bundles from source, and the page and prover the workflow copied in,
  and leaves out the rest of the monorepo and any signing file. EAS tests each folder's path without
  a trailing slash, so a pattern that ends in one never matches a folder: on 2026-11-26 such
  patterns made the first upload empty. No pattern there ends in a slash, and `test/release.test.ts`
  fails when one does.
- **The clock numbers every build.** `app.config.ts` gives each build the minute of its
  `expo prebuild` ([The production build's settings](#the-production-builds-settings)), and EAS runs
  that prebuild on its build machine. So a build from EAS and a build from a Mac take their numbers
  from one clock, and each is higher than every build of its app before it. Two builds of one app
  collide only within the same minute, and then the store refuses the second. `cli.appVersionSource`
  is `local` and no profile sets `autoIncrement`, so EAS keeps no count of its own that a build from
  a Mac could overtake. EAS also reads `app.config.ts` on the runner that starts the build, so the
  build's page on expo.dev shows that runner's minute, which can come a few minutes before the build
  machine's. The store shows the build's own number.
- **Signing.** EAS holds each app ID's signing credentials and signs the release build with them,
  where a local build signs with the debug key that `expo prebuild` writes unless Gradle is given
  the release key ([Google Play](./android.md#google-play)).
  - **iOS:** a distribution certificate and an App Store provisioning profile per app ID, which EAS
    makes through the team's App Store Connect API key. Nothing comes from a Mac.
  - **Android:** each variant's upload key, which the holder of the keys uploads to EAS from the
    computer that keeps them. Staging's is the team's staging key, `FA:AA:FD:87:…:CA:D6`, which is
    also the key Play signs the staging app with, so a staging build from EAS signs in when
    installed by hand too. Production's is the production upload key, `85:22:D2:81:…:23:ED:43`, and
    Play signs the production app with keys Google generates. Without a person, EAS makes up a
    keystore for an app it holds none for, and Play refuses a bundle that key signs. So the workflow
    stops before an Android build while the key EAS holds for the app is missing or is not the
    variant's upload key, whose SHA-256 is its `uploadCertificate` in `app.config.ts`.
- **Sending.** Each submit profile sends its iOS build to TestFlight under its app ID, where the
  team's internal testers can install it once App Store Connect has processed it, and its Android
  build to its app's Play internal testing track. No profile sends a build further: to external
  testers, closed testing, production or App Review. `test/release.test.ts` fails when a profile's
  Android track is not `internal`. EAS submits with the App Store Connect API key and a Google Play
  service account key that it holds. Google's API cannot make an app's first upload, so each Play
  app took its first build by hand.
- **One Xcode.** EAS builds the app on its `macos-tahoe-26.6-xcode-27.2` image, and the workflow
  builds the framework with Xcode 27.2, the Xcode it was tested with
  ([the native prover](./native-prover.md#build)). `test/release.test.ts` fails when the two part.
- **The prover's source can vanish.** The workflow fetches barretenberg at a commit of an open
  upstream pull request, which a rebase there removes ([the pin](./native-prover.md#the-pin)). Until
  a team repository mirrors that commit, a fresh build may fail to fetch it.

## Mandatory updates

The app refuses to run a build older than a minimum, so a release can make everyone update.
zkmoney-api holds a minimum for each platform on each tier
([how to set it](../../iac/docs/services.md#set-the-mobile-apps-minimum-version)), and the app reads
it with `GET /v1/app/minimum-version` from its own tier: `api.dev.zk.money` for the staging build
and `api.zk.money` for production (`zkmoneyApi` in `app.config.ts`). React Native asks, not the
page, so the bridge doesn't change. It asks the service directly, not through the wallet proxy the
page sends usage data through ([Usage data and error reports](#usage-data-and-error-reports)): the
minimum is public, and the proxy answers POST alone, to add a key this read doesn't need.
`app.config.ts` hands the URL and the store pages to the app in `extra.appUpdate`, which it reads
through expo-constants. `src/logic/appUpdate/appUpdate.ts` holds the rules.

- **What counts as older.** The minimum is written as the app reports its version, `version+build`,
  such as `0.1.1+202612031200` on iOS or `0.1.1+29409840` on Android. A build of a lower version is
  older, and so is a build of the same version with a lower build number. A minimum with no build
  number, such as `0.1.1`, compares versions alone, so it stops every 0.1.0 build and no 0.1.1 one.
  Between builds of one `version`
  ([The production build's settings](#the-production-builds-settings)), only a minimum with a build
  number can stop the older one.
- **When it asks.** At launch, without holding the first screen, and each time the app returns to
  the foreground, at most once every 15 minutes after an answer. A blocked app asks on every return,
  so a lowered minimum lets it back in.
- **Failing open.** Only an answer whose minimum is above the running build blocks. A request that
  fails, answers with an error, or takes more than 3 seconds is ignored and changes nothing. An
  answer with no minimum, a malformed one, or one of another shape counts as no minimum. So a build
  runs as before when the route isn't deployed, the service is down, or the phone is offline.
- **The Update screen.** It stands in for the whole app, the demo included, as
  [a blocked app](#a-blocked-app)'s screen: Update zk.money, with one button, Update, to the build's
  own page in its store (`stores` in `app.config.ts`): TestFlight and Play's internal track for
  staging, the App Store and Google Play for production. Nothing on the phone changes. A screen that
  was open when the block came is gone, and the wallet starts afresh if the block lifts. A passkey
  sheet already up stays until the person closes it.

## A blocked app

When nothing works until its cause clears, one full screen stands in for the app, laid out as the
welcome is: the brand tile with a badge for the cause, what happened, one button, and Report under
it for a fault the person can report (`src/views/BlockedScreen/BlockedScreen.tsx`, Paper's "Errors
(app)" B1.1 to B1.5). `src/logic/blocked/blocked.ts` picks the screen from the page's state, the
app's starts of the page and the boot's trouble.

- **Your wallet didn't start.** The boot failed, and the page tries again by itself. The screen
  stands in for the welcome, or for the shell once a passkey answered, from the first failed try:
  the next try waits at least 2 seconds, and the way in can't go on meanwhile. It holds while the
  page tries again, which posts the wallet loading, and goes by itself once a boot succeeds. Try
  again spins while a try runs, and asks the page's `retryBoot`, which boots the wallet again at
  once. Report sends the boot's failure. A hold on the title opens the demo, as on the welcome
  ([The demo](#the-demo)).
- **Your wallet didn't start, with no page.** The native module refused to start the page, or the
  page posted no state within 120 seconds, the native module's own wait for it. Nothing tries again
  by itself, so the words say to try again or to open zk.money again, and there is no Report: no
  page runs to send one. Try again starts the page again. After a refused start it spins while the
  new page loads; after a timeout the page already runs, so it stops once the native module answers.
  A start that failed asks the native module again, but the module starts its web view once a
  process, so nothing reloads a page that loaded and never posted.
- **Can't reach the network.** The same, for a boot that could not reach the network, with no
  Report.
- **Update Android System WebView.** Android's WebView lacks what the page needs
  ([the Android app](./android.md#the-web-view)), and Open Google Play opens its page in the Play
  app, or on the web without it. It has no Report: the page can't run on the phone to send one.
- **This screen stopped working.** A screen that throws while it renders, which closes a release
  build otherwise. `src/views/CrashBoundary/CrashBoundary.tsx` catches it around Root, and Try again
  mounts Root afresh: the page runs apart from it, so an open account stays open. Report goes
  through the page while one runs, with `reportCrash`: the error's name and message, without its
  stack.
- **Update zk.money.** A build older than the minimum ([Mandatory updates](#mandatory-updates)).
- **A build fault.** A build without its page, or with a page of another protocol, says the wallet
  didn't start and to update the app, with Update to the build's page in its store. A development
  build shows why under the words.

Each screen tells VoiceOver and TalkBack what happened as it comes. A sheet that was up slides away
under the screens Root shows. The crash and update screens stand in for Root itself, so they take
its sheets with them.

## What the app does

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's
phone layout, with its font, colors, icons and words, and show only what the page can do. A deposit
shows only as a row of activity. The page's state picks the screen (`src/logic/screen/screen.ts`):

- **The welcome, until the passkey answers.** A phone nobody is signed in on opens on the welcome, a
  full screen in the shell's place, with no top bar or search dock
  (`src/views/WelcomeScreen/WelcomeScreen.tsx`). Once a launch, the launch screen's 120 pt brand
  tile rises into place as the words and buttons fade in, and with Reduce Motion it fades in where
  it lands. Until the page's first state names its network, the tile stands alone. On a phone that
  remembers no account, the welcome reads Money that moves privately, with Create an account, which
  starts the sign-up at once and reads Try again after a failed one, and Log in, which asks for any
  passkey of the domain. One remembered account gets Welcome back, @tag: the brand tile carries the
  account's initial on its corner (`BrandTile`'s `account`), with Log in as @tag and Use another
  account under it. Two or more get Choose an account, which lists them, the last used first, with
  Use another account and Create an account under them. Tapping an account asks for its passkey, or
  lists its passkeys first when it has several, or asks for Face ID, Touch ID or a fingerprint when
  it is the account the phone kept and that check was closed. A swipe to the left shows Remove
  behind the row (`src/views/AccountRow/AccountRow.tsx`), which VoiceOver and TalkBack offer as the
  row's action, and Remove asks once. Removing an account deletes its entry. Removing the last
  account used also runs the page's `signOut`, which deletes its Face ID copy and any data of it the
  phone still holds, and its row goes once that sign-out did, so a failed one leaves it, under an
  "Account not removed" tile whose Try again removes it again. While the app asks the phone, the
  button that asked spins under the passkey sheet: Log in as @tag while a launch asks for the
  remembered account's passkey by itself, Unlock with Face ID while iOS checks for the account the
  phone kept, and Create an account until the phone has saved the new passkey. A link that asked,
  such as Use another passkey, gives its place to a spinner. Until the phone answers, the welcome's
  actions and links take no tap, and Root refuses a new log-in, sign-up or Face ID check while a
  passkey or Face ID is asked. A closed passkey sheet and a failed sign-in or sign-up each show a
  line under the buttons, with Report for a fault the person can report. A boot in trouble blocks
  the app instead ([A blocked app](#a-blocked-app)). The app's own sheet rises over the welcome only
  when the way in waits on the person: Log in as @tag, which lists the passkeys of an account with
  several (`src/views/PasskeyChoiceSheet/PasskeyChoiceSheet.tsx`), and in
  `src/views/WayInSheet/WayInSheet.tsx`: No wallet for this passkey, with Try again; Upgrade your
  account, for an account still on the previous version of zk.money; Android's No zk.money passkey
  on this phone; and Enter your @tag, with Continue and Cancel, for a passkey that carries no @tag.
  The log-in buttons are disabled in a build that cannot sign in, and while a sign-out deletes an
  account's data.
- **Accounts, before the account opens.** Once the passkey or Face ID answers, and the person typed
  the @tag a passkey doesn't carry, the shell and Accounts draw, as skeletons: a block for the
  total, Receive and Send disabled, and the Wallet row's figure. Wallet, opened then, draws the same
  way, with skeleton rows of activity. The menu's button shows the remembered account's avatar, or
  the brand tile on a phone that remembers none, and the search takes no typing. A notice under
  Receive and Send says where the way in stands and changes in place: the wallet starting, with
  Passkey confirmed once the passkey has answered, a new account being created, finding the account
  (with the time it has taken once the network is slow), clearing another account's data, opening
  the account, then syncing the wallet (with the time it has taken on a long first sync). Wallet
  shows the same notice. Receive opens once the account does, Send once the balance is read, and the
  skeletons cross-fade into the figures. `src/logic/walletFirst/walletFirst.ts` maps the way in to
  the welcome and to what the shell shows.
- **The shell**, once an account is signed in: the web wallet's phone header and page, with the
  search dock at the screen's foot (`src/views/Shell/Shell.tsx`, the design system's `SearchDock`):
  a round grid button that lists the tabs, and the search at full width beside it. With `searchDock`
  off, the platform's own tab bar and the header's search take its place. The search looks a name up
  as the user types, and a name that can be paid opens the pay sheet. It also lists the saved
  Ethereum wallets whose name holds the typed letters, under Saved wallets, and a tap on one opens
  its chat, as Send to a wallet address does. A link pasted into it opens what it asks for once the
  page has read it, as the scanner does: a paylink its claim sheet, a split link its sheet, a pay
  link or a @tag Send on that tag, and a saved contact's link their page. A paste is a change that
  puts more than one character in at once, so a link typed key by key only shows a row to tap, and
  Search takes that row too. A request or connect link shows that the app can't open it yet. The
  menu is the system's own (the design system's `Menu`): a UIMenu that grows out of the menu's
  button on iOS, and Material's dropdown menu under it on Android. It holds [Settings](#settings)
  and Log out, which is drawn as destructive. Log out keeps the account on the welcome. It asks
  first, and until the page has signed out a spinner covers the screen, so nothing else starts. When
  the page could not be asked, a tile under the balance of the tab it left from says so, with Try
  again, until another tab or page opens. While the page still prepares, proves or sends a payment,
  Log out names it and waits for it instead (`stoppedByLogOut`, in `src/logic/signOut/signOut.ts`).
  A payment the person queued behind that one waits on its pay sheet, which covers the menu. While a
  new account's @tag registers, Log out says to wait for the first deposit. Once its registration
  stopped or failed, Log out says that logging out loses the account, and the welcome no longer
  lists it. The page's last state shows the account until its reload, so the shell waits for that.
  When the delete failed, Welcome back says the data stayed. The menu's button is the account's
  avatar.

The shell's tabs, Accounts, Wallet, Savings and Investments, are there from its first frame, in the
platform's own tab bar, which the search dock hides and whose tabs its grid button lists (`BAR_TABS`
in `src/logic/stack/stack.ts`, `TABS` in `src/views/Shell/Shell.tsx`, and `BarTab`). The tabs never
change, since Android's bar draws a tab added later blank. Savings' page shows its skeletons until
its vaults are read, and a $0 as loading until the boot sync ends and the account's moves are
rebuilt from the chain (`movesRead` in `packages/mobile-engine/src/app/savings.ts`), and keeps Add
to Savings and Move to Wallet off until the boot sync ends and this session reads every vault
(`savingsMovable` in `src/logic/savings/savings.ts`), as do the search and a vault's details. When
the wallet lists no vault and the account holds none, it shows $0 and No vaults yet, as the demo
does. Activity isn't a tab: it opens from Wallet's and Savings' View all and from the search. The
dock shows on a tab's own page and steps aside for every page with its own head. The app opens on
Accounts, and the way in draws there once the passkey or Face ID answers: after a cold open, a
sign-in, a sign-up or a sign-out, the shell's first frame is Accounts, and the app stays there as
the way in ends. Accounts, Wallet, Savings and Investments each show the payment notices, and Wallet
the demo's notice too, so a payment that has not ended as the way in ends, such as one an earlier
page left as the app closed, shows on Accounts as the app opens. A claim, a send or a withdrawal the
person starts turns to Wallet once its passkey answers. Each tab holds a stack of pages, the
platform's own (`PageStack`, a UINavigationController on iOS). Activity, Receive, Send, Settings and
Notifications open over the tab they were opened from, and Contacts and a contact's page open over
the page they were opened from, in that page's tab. A page opened over another slides in over it,
and the page under it stays as it was. A page goes back with its back button, a swipe from the left
edge on iOS, which the page follows and which falls back when it stops short, and Android's back
gesture or key. A tab's own page has nowhere to go back to. Back waits while a sheet is open, which
takes the swipe and the back key itself, as while a payment waits for its passkey or before a new
paylink is shared, while the account signs out, and before an account has opened. An open menu takes
Android's back and any touch outside it, and closes before anything goes back
(`src/logic/stack/stack.ts`). A tab's page mounts the first time the tab opens. Leaving a page
discards what it held, such as Receive's amount and note, or Activity's filter. The pages:

- **Accounts**: Total value, which adds up every account, with Receive and Send, and the accounts
  under it, each with its figure. A tap on one opens its tab. It lists the Wallet, as Available to
  spend, and Savings under it once the page reports Savings: `savingsAccount`
  (`src/logic/accounts/accounts.ts`) gives Accounts its figure and what it earns, and Total value
  adds it up. When an earlier session stored the account's shares, the row shows from the open,
  while the app syncs, and the figure shimmers until the boot sync ends, the account's moves are
  rebuilt and this session reads every vault's shares again; with none stored, it waits for the
  first balance. A $0, there and in Total value, shows as loading until the account's moves are
  rebuilt, since a phone that logs in again holds no shares before that. The boot sync stops waiting
  for the rebuild about three minutes after the first balance. The rebuild goes on, and Add to
  Savings and Move to Wallet open while the $0 still loads. A rebuild that failed waits before it
  runs again, up to an hour, but also runs each time the app opens, after the first balance. The eye
  hides every figure, as on Wallet. Between Receive and Send and the accounts, a new account's setup
  card (`SetupCard`) shows Finish setting up with Add money until the first deposit, then that
  deposit's steps while it is on its way. The account a sign-up opened shows it from Accounts' first
  frame, while the reads that prove its $0 still run (`noMoneyYet` and `signedUpAccount`, in
  `src/logic/receive/receive.ts`): its activity reads in full only once the scan of its history
  reaches the chain's head. When the first money lands while the app that saw the account at $0 is
  open, `TagReadyCard` takes its place, @tag is yours with Share, until the person closes it. A
  sign-up lands on Accounts. The deposit page's last button goes back to the tab Add money opened
  over and names it, such as Back to Accounts or Back to Wallet. Until the first money, the page
  watches Ethereum for deposits whichever tab is open.
- **Investments**: after Paper's Investments with Assets, as the web's Investments page: the worth
  of the account's investing assets together, with Deposit and Withdraw under it, then Assets, a row
  per asset with its units, their worth and how they moved today, then More coming soon
  (`src/views/InvestScreen/InvestScreen.tsx`). With several assets, the total's Deposit and Withdraw
  open the first asset that takes each. A row opens the asset's page, which shows the units held and
  their worth, its price, its chart over a span the person picks and how the price moved over that
  span, its own Deposit and Withdraw, then About with the market figures
  (`src/views/InvestAssetScreen/InvestAssetScreen.tsx`). The engine works out the total, each row's
  worth and move, and the span's move with the web's own selectors, and the app only shows them. A
  finger on the chart shows the price under it. Until the page has an asset to show, Investments
  says it is coming. The engine lists only the assets deposited as themselves, such as ETH: one the
  profile buys through a swap from Main, with a `base`, waits until the app can buy it
  (`src/app/boot.ts`). Accounts lists Investments under Savings once it has one, and Total value
  adds it up. The engine picks each asset's Deposit, Withdraw and Add money row with the web's own
  functions (`selectInvestView` in `packages/mobile-engine/src/app/invest.ts`). Deposit shows once a
  deposit coin takes the asset and the profile still lists it. It opens the asset's deposit address,
  as the web's Invest deposit sheet does, with Back returning to the page it opened from. The
  address shows once the relayer was told of it, since money sent before that would wait there
  (`src/app/announcedAddress.ts` in `packages/mobile-engine`). Until then the page says it is
  creating the address, and a failure offers Try again, which goes on with the same address. Deposit
  opens Add money instead while the account claims its @tag or owes its registration. On Ethereum,
  Add money also lists each asset's deposit coin, such as ETH, after the dollar coins and over the
  network's name like them, and its row opens the same deposit address, with Back returning to Add
  money. It lists none while the account owes its registration or its @tag still shows as pending,
  since only a dollar coin pays the registration. Withdraw shows once the account holds some of the
  asset, delisted or not, and opens its withdraw sheet: an Ethereum address and an amount, priced by
  the page, then a review, and the asset paid out as ETH
  (`src/views/InvestWithdrawSheet/InvestWithdrawSheet.tsx`). The sheet follows the withdrawal while
  it runs. The payment notice shows it only as a red tile, once it failed or zk.money closed before
  it went out, or as an amber one, once five minutes passed with no block. Both read its row in
  Activity (`investNotice` in `src/logic/payment/payment.ts`), so they show its figure in ETH and
  only once the row says the same. The red one opens the outcome that says the ETH is still in
  Investments, and doesn't show for a failure the person already read on the sheet. The amber one
  opens the row. The balance a pay sheet spends does not count it. The sheet stays until the page
  sends the burn, and says so when a failure after the burn may have moved the funds.
- **Wallet**: the balance, with Receive and Send, and the three newest rows of activity, or of what
  is pending, with View all. Send waits for the first balance read. The balance is in dollars,
  floored to the cent, as the web wallet shows it. The page says so while a deposit may be missing
  from the figure. The eye beside it hides the balance as dots, here and on the pay sheet, and the
  phone keeps that choice.
- **Receive**: Receive first asks how (`src/views/ReceiveSheet/ReceiveSheet.tsx`): zk.money user,
  Request link, Split a bill where the build has it, or Add money. zk.money user opens Request money
  (`src/views/AskScreen/AskScreen.tsx`), which lists the recent zk.money users and finds others by
  their full @tag, as Send does. A tap on one opens their chat with the request sheet over it, the
  same sheet their chat's Request opens. Back from the chat returns to Request money. Its foot
  offers a request link to someone not on zk.money. An account whose passkey carries no @tag cannot
  request money: Request money says so in place of the search, and offers no request link. Request
  link (`src/views/RequestScreen/RequestScreen.tsx`) makes a request link for the amount, or none
  for any amount, and the message as the user types, and shows it as a QR code with Share link and
  Copy link. Share link and Copy link hand out the link's short form, and the first of them
  publishes it (A request link's short form, in [Paying and requesting](#paying-and-requesting)).
  The code shows the short form once a block holds it. If the publish fails, Request link says so
  under the code. An account that holds no money and has received none goes from Receive straight to
  Add money (`noMoneyYet`, in `src/logic/receive/receive.ts`): its @tag registers with its first
  deposit, and until then a contact's app drops its requests.
- **Send**: Send first asks how (`src/views/SendSheet/SendSheet.tsx`): zk.money user, Paylink or
  Wallet address. Wallet address opens Send to a wallet address
  (`src/views/WithdrawScreen/WithdrawScreen.tsx`), which takes a pasted Ethereum address, shows it
  with a warning when no earlier withdrawal went there, and opens the pay sheet to it, which names
  the network fee and, where the address takes more than DAI, the coin it arrives as. Paylink opens
  the pay sheet for a paylink, for someone not on zk.money. zk.money user opens Send to a zk.money
  user, with the recent zk.money users and View all, which opens Contacts with its own search. A
  full @tag typed in Send's search finds the user, in the book or the registry, and a tap on their
  card or on Send pays them. A tap on a contact the search matches pays them too. A contact's page
  shows the transfers with them as a chat, with Request and Send. Request opens a sheet that works
  like the pay sheet, with the amount and a message (`src/views/AskSheet/AskSheet.tsx`). Once the
  contact has the request, the sheet closes on their chat, and a toast over it says "Requested
  $20.00 from @tag" for a few seconds. The page adds someone new to the book, and renames or deletes
  a saved contact.
- **Notifications**: the bell beside the QR button opens the web wallet's notifications, newest
  first, from wallet-features' bell (`notificationsAction`). A dot on the bell and a count in the
  header show the entries not yet seen, and leaving the page marks them read, as a tap marks one.
  Clear all clears them, and swiping a row to the left clears that one, as the web panel's Dismiss
  does. A row whose work still runs has no swipe. A row opens the detail sheet of the Activity row
  the web's bell opens, where the app lists that row (`openedRow` in
  `src/logic/notifications/notifications.ts`): a transaction's, a deposit's by its address, a
  withdrawal's by its id, a Savings move's by its burn, and a request link's, or the receive that
  paid it. A key's add opens Account protection in place of the web's Passkeys sheet, read or not,
  and its words name the key it adds, the phone key or a backup passkey
  (`src/app/notifications.ts`). Opening it marks a payment's result or a live entry read, and clears
  any other entry. A tap on an unread row that opens nothing marks it read, and it stays listed
  while recent (`entryTap`). A read one does nothing, and so does one whose row Activity hasn't read
  yet. The page leaves out a request link that published (Théo, 2026-12-07). The page lists the
  entries, not the payments in progress, which the payment notice on Accounts, Wallet, Savings and
  Investments carries. No entry shows as a toast. Beside the entries, by time, it lists each open
  request a contact sent the account over XMTP: "Money requested", then who requested it, for how
  much, and their note, with the clock their open bubble shows. The web's bell lists no request, so
  the app words these rows, and the page keeps which ones were seen or cleared with the account's
  records (`src/app/requestNotices.ts`). A request counts as unseen until the page is left or the
  request opened, here or in the sender's chat. Tapping one opens the request's sheet, as its bubble
  in the sender's chat does, where it is paid or declined. It leaves the list once answered, or when
  cleared, which leaves it open in the chat. A request from someone outside the contact book never
  lists here: it stays under Contacts, as on the web.
- **Activity**: opened by Wallet's View all, by Savings' View all on the Savings filter, or by
  Activity in the search. The account's transfers, the links it made, its request links, its splits,
  its deposits and its Savings moves, filtered by kind and grouped by day. As on the web, a deposit
  that bought the account's @tag lists under the @tag, marked Registration, and what the tag cost
  lists apart, as a Tag purchase under it. A split is one row with how many paid, and it opens the
  split's page. Any other row opens the transaction's detail sheet, which shares and copies a link
  the account made. The app can't recover a deposit no sweep can move, marked Needs recovery, so its
  sheet says the money is still at its deposit address and offers Recover on web, which opens the
  web wallet of the build's network, and Copy address, for the web's Settings › Recover a Deposit.
  Until the page holds the deposit's message secret, half the recovery key, the sheet says to check
  back later instead, with no buttons, as the web's does. The engine sends that address and the web
  wallet with the deposit's item, or that it is pending (`recovery`).

A send to a name and a paylink open the web wallet's pay sheet (`src/views/PaySheet/PaySheet.tsx`):
an amount within what is available and a note, then the wait, which names the payment and the step
the page posts: Preparing, then the passkey. A request that fixes its amount, a contact's, a request
link's or a split's share, opens the sheet as the web's share sheet (`SharePaySheet`) shows it, in
its words (`src/logic/pay/sharePay.ts`): Pay @tag, or the name the person saved for them, over the
share's line or the request's note, then the amount, Balance and Pay, with no note field, since the
amount can't change. The request's note still goes with the send. A request link's sheet says paying
adds the requester to the contacts, unless the person saved them. While the balance is short of the
amount, Add money takes Pay's place. It opens Add money, and once the person leaves Add money and
the balance covers the amount, the sheet opens again on the request. Another sheet or a sign-out
drops it. The web's share sheet opens on a paid page for a request already paid. The app's has none:
a split link's sheet shows that page for a share the account's sends already pay
([Paying a split link](#paying-a-split-link)), and the page doesn't say whether the account paid a
request link. A send's sheet closes once the passkey has answered, and Wallet carries the payment
from there (`src/views/PaymentNotice/PaymentNotice.tsx`, `src/logic/payment/payment.ts`). A row
leads its activity, `@tag · Proving privately · Now`, until the page lists the transfer itself.
Accounts, Wallet, Savings and Investments each show the payment's notice under their balance, so it
stays in view whichever tab the person opens. Only the tab on screen plays its haptic, and
`PaymentVoice`, which Root renders once beside the tabs, says the result to VoiceOver, so a tab that
opens later doesn't say it again. A notice under Receive and Send names the step, Making your
payment private or Sending, under the payment, Sending $25.00 to @tag, or for a paylink whose sheet
closed once its link showed, Creating a $25.00 paylink, and says Sent to @tag for a few seconds once
the payment is `sent`, then goes. In a block, the row reads as the transfer's. When five minutes
pass with no block, an amber tile says the payment is not confirmed yet and that new payments wait
for it, and opens the payment's row, which shows Pending. The page goes on watching it. A payment
that fails once Wallet carries it turns the notice into a red tile, such as Money not sent, which
opens its outcome, with Report and Try again, which opens the sheet to the same @tag, or a
paylink's, with the same amount, and the row reads Failed. The tile goes once the person leaves that
outcome, from the tile, the row or a sheet that became it. A failed move with no outcome to open
keeps Try again and Report on its tile. One whose burn reached the network shows amber, with Check
Activity and Report and no Try again. When the send was paying a contact's request, Try again opens
the sheet on that request with the amount it sent, so the next send still settles the request
instead of leaving it open to be paid again. A payment that goes and fails before Wallet carries it
turns the sheet into its outcome, as its row opens it, with Report and Try again, which shows the
step it was confirmed from again with the same amount and note, and a withdrawal's ETH for gas still
picked, and sends nothing until a confirm. A withdrawal's outcome strikes its total, the amount and
the ETH for gas. A refusal, a network that didn't answer, or a failure the app has its own words for
shows on the step instead. A paylink's sheet shows each step until the passkey has answered, then
the link, with Share and Copy paylink, as the web wallet does: the flow named the link before the
passkey asked, and the page put it on the running payment. Closed from then on, the sheet leaves the
paylink to the payment notice. Until the transaction is in a block, the line under the link says it
can be shared now and claimed once the network confirms it. If the paylink fails once its link
shows, in its proof, on its way or in its block, the sheet turns into its outcome, Paylink not
created, which says the money is still in the Wallet, with Report and Try again, which opens the
form with the same amount and note. A failed reply once the node has the transaction can't say that,
so the sheet follows the payment until its block says how it ended (`linkStanding`). If the page
goes away before it replies, the sheet keeps the payment as it last saw it: one the node has shows
its link, and one it doesn't reads Paylink pending and asks the person to wait before creating
another, until the page that loads next restores the payment. Activity lists the link too, with
Share and Copy, so the sheet closes without asking, shared or not. After 20 s of Preparing, the
sheet says it is taking longer than usual, with the time counting up. While the sdk holds the
payment for the last one's block (`waitsForLast`), the sheet says instead that it is waiting for the
last payment to land. Send stays on while a payment waits for its block, but the page takes no
payment until the last one has landed ([Paying and requesting](#paying-and-requesting)), so a
payment confirmed before then waits on its sheet, which says it is waiting for the last payment to
land. The sheet can still close then, and nothing is sent, but a close in the moment the payment
goes stops nothing: the passkey asks, and the payment goes on. It asks the page for the payment
once, when the last payment is in a block, and while the app is in front, since the passkey asks
only in front: if the last payment landed while the app was away, the payment goes when the app
returns. When the last payment fails while this one waits, the sheet holds it instead: its form
shows again under a tile that says the last payment didn't go through, and Send asks for this one
once the app is in front. The tile's View last payment drops this one and opens the last one's
Activity sheet, or Wallet while Activity doesn't list it yet. A Savings move's sheet holds it with
Send anyway and Cancel. The payment notice keeps that failure meanwhile. A payment confirmed after
the last one had already failed goes at once. If iOS or Android ends the page or the app while a
payment waits on its sheet, the payment never goes: once the account opens again, a second red tile
under the payment notice says zk.money closed before the payment went out, and opens its outcome,
with Try again, which opens the sheet with the same payee and amount, and the same contact's request
when it paid one, until the app asks for the next payment. A dropped move's tile opens nothing and
has no Try again. Its two minutes for the passkey ([Signing a payment](#signing-a-payment)) start
then (`queuePayment`, in `src/logic/payment/payment.ts`). The wait, the ask and the reply live
outside the sheet (`followSends`, in `src/logic/payment/sends.ts`), so a sheet that the claim sheet
showed in place of shows the payment where it stands. A waiting payment does not go while the claim
sheet shows, where its passkey would seem to be the claim's, and never goes once the account signs
out. The demo's passkey is simulated, so its payments do not wait for the app in front. The line
under the amount, "Available", shows what can be spent: while the last payment waits for its block,
past the five minutes too, that line, Max and the amount check take the payment off the balance, so
a payment confirmed then fits what it leaves (`spendable`). VoiceOver hears the wait for the last
payment, a payment held after it failed, the passkey's step, the result and a failure, and with
Reduce Motion on the light along the notice's foot does not show.

A sandbox build cannot ask for a passkey, so a development build of one signs in with a test
passkey's recorded answer, which it reads from `EXPO_PUBLIC_TEST_PASSKEY`
([how to set it](../../packages/mobile/README.md#sign-in-on-a-sandbox-build)). The page takes a
recorded answer as it takes a fresh one, because it never picks the challenge. The answer holds the
PRF outputs that derive the account's master key, so it must come from an account to throw away. The
app uses it only when iOS cannot be asked (`src/logic/passkey/passkey.ts`). A release build never
reads the variable, so a release build of a sandbox page cannot sign in. A mainnet build signs in
only through the phone's passkey sheet, even when it holds a recorded answer
([Where keys rest](#where-keys-rest)).

These are not built:

- **The rest of the Session's Tasks.** The account's **Session** runs only the transfer scan, link
  sweep, reorg, operation and refuel **Tasks**, the deposit scan and claim, the withdrawal tracker,
  rescan and reports, and the Savings lookup and the moves' settle and replay. Upgrades and the
  other domains of the web's **Session** have no **Tasks** in the page. The account's XMTP client
  and its inbox **Task** run as the web's do, while the app is in front.
- **XMTP installations.** The page builds the web wallet's XMTP client, which registers a new
  installation in the account's XMTP inbox whenever it starts without its local database, and
  revokes the inbox's oldest once the inbox holds ten. The page deletes its data at every sign-out,
  so each sign-in registers one.
- **Taking a link back.** Activity lists the links an account made, but the app takes none back.
- **Adding a contact from a link.** A connect link opens the app, which offers to open it in the
  browser, where the web wallet takes it ([Links](#links)).

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in two places, where the web wallet's ordering lives in its
own sign-in and deposit flows:

- `src/app/signIn.ts` settles the passkey's key, and maps the sign-in's outcomes to its errors, as
  the fresh-device branch of the web wallet's `enterOnce` does
  (`wallet-features/src/flows/onboarding/oxideOnboarding.ts`);
- `src/app/account.ts` builds the identity catalog as front-core's `oxideGenerations.ts` does,
  without the retired rollups, and reads the account's L1 identity through the boot's L1 client,
  which gives up within seconds. Its other chain reads go through front-core's page chain, as the
  web wallet's do.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to
its own ordering does not reach the page. The page's bundle is also larger than it needs to be,
about 80 MB: the page imports front-core through `./headless`, which re-exports all of front-core's
React-free code, so importing its **Service** and **Store** brings in all of that.
