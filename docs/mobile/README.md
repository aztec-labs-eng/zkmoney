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

| Package                  | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/mobile-engine` | The page. A workspace member, built with Vite against sdk, front-core and wallet-features. `src/app` composes the wallet, `src/platform` holds the web view adapters, and `src/protocol.ts` types the bridge.                                                                                                                                                                                                                                                                       |
| `packages/mobile`        | The Expo app. It is outside the pnpm workspace, with its own lockfile, so React Native stays out of the monorepo's install. `modules/wallet-engine` is its one native module, in Swift for iOS and in Kotlin for Android ([the Android app](./android.md)). In `src`, `views` holds a folder per view with its copy, when it has one; `logic` holds a folder per module of code with no UI (the engine client, and the rules and formatting the views use) with its copy and tests. |
| `packages/design/mobile` | The app's design system, `@obsidion/mobile-ds`: its tokens and React Native components, over [design-core](../conventions/design-core.md). It sits with the other design packages, but it is a member of the app's pnpm root, so React Native stays out of the monorepo's install. The app's Metro compiles it and resolves its imports from the app.                                                                                                                               |
| `packages/mobile-prover` | The build of [the native prover](./native-prover.md). A workspace member with no dependencies, which writes one framework per Aztec major version.                                                                                                                                                                                                                                                                                                                                  |

The app takes two things from the page: its built `dist`, which `pnpm engine:sync` copies into the
native module, and the types in `protocol.ts`, which the app's tsconfig maps by path. It takes the
prover's built framework the same way, with `pnpm prover:sync`. At run time it imports two workspace
packages, both from source. Its design system imports design-core's dependency-free modules. The app
imports wallet-features files as `@obsidion/wallet-features/<path>`, through a `link:` dependency
that installs none of wallet-features' own dependencies, and Metro bundles their TypeScript through
the package's `source` condition. It takes only files that wallet-features' Hermes check compiles:
[a test](../../packages/mobile/src/walletFeatures.test.ts) fails on an import from `engine/`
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
  text, because the amount can exceed what a JSON number holds. While the page runs work that iOS
  would pause with the app, the state adds `busy` ([Leaving the app](#leaving-the-app)). The state
  also carries the phone's settings, `prefs`, such as whether the wallet hides balances. The page
  keeps them in its local storage (`src/platform/prefs.ts`), so they outlive a sign-out, which
  deletes the page's stores alone. The native module keeps the last state, for an app that starts
  listening after the page posted it.
- **Stores, from the page.** Once an account signs in, the app subscribes to one of the page's
  front-core **Stores** by name with `storeSubscribe`. The page posts `{ kind: "stores", body }`
  with the Store's value then, and again after each change, with the changes of one front-core batch
  in one message (`src/app/storeBridge.ts`). `BridgedStores`, in `src/protocol/stores.ts`, lists the
  Stores: `operations`, the **Session**'s **Operations** as the web's notifications panel reads
  them, and `paymentRun`, the running payment's steps that only the page sees
  ([Paying and requesting](#paying-and-requesting)). A bigint crosses as front-core's
  `{ "$bigint": "…" }`, and a Store that empties crosses as `null`. The app reads a Store with its
  engine client's `store(name)`, and subscribes again when another account opens or a new page
  loads. Android's module does not post Stores yet.
- **Requests, from the app.** `EngineRequests` lists them, each with its params and its result:
  `blockNumber`, `signIn`, `signInAction`, which answers a sign-in that waits for the account's @tag
  ([Signing in](#signing-in)), `signOut`, `createPasskey`
  ([Creating a passkey](#creating-a-passkey)), the four an account pays and asks with, `findTag`,
  `send`, `createPaylink` and `createRequestLink` ([Paying and requesting](#paying-and-requesting)),
  the three that keep its contact book, `addContact`, `renameContact` and `removeContact`, and
  `savePrefs`, which keeps the phone's settings. `savePrefs` takes the web wallet's name for the
  same job: settings are no flow, so it does not follow the `<flow>Action` convention below.
  `storeSubscribe` and `storeUnsubscribe` keep the Stores above. `send` and `createPaylink` are the
  **Session**'s actions, which the store bridge finds by name, and each replies once its payment has
  ended. A request never rejects: the reply is `{ ok: true, value }` or `{ ok: false, failure }`,
  where `failure` holds a `WalletError` code. A page that cannot answer, because it has not loaded
  or iOS ended its process, gives `wallet.notReady`.
- **Signatures, from the page.** To send a transaction the page asks the app for the signed-in
  passkey's signature over the transaction's hash, and the app decides whether to ask iOS
  ([Signing a payment](#signing-a-payment)).
- **The store key, from the app.** The page asks the app for the key its databases are encrypted
  with as it boots, and has the app forget it when the account signs out
  ([Where keys rest](#where-keys-rest)). The key crosses as hex.
- **New passkeys, from the page.** During a sign-up the user confirmed, the page asks the app to
  create a passkey, and to read its PRF once when the creation gave none
  ([Creating a passkey](#creating-a-passkey)).
- **The app's lifecycle, from the app.** Swift calls the page's `zkmEngine.lifecycle` when the app
  leaves or returns to the foreground, and when iOS ends the background time it held. The page tells
  Swift when its work that needs that time starts and ends ([Leaving the app](#leaving-the-app)).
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

In the page, `createEngine` builds the wallet as a front-core **Service** and derives the state as a
**Store**, and `serve` puts both on the bridge. A failed boot retries with a backoff, because a
phone loses its network often. Once the boot checks pass and the stores open, the boot opens
front-core's **Page** over the page's own platform (`src/platform/mobilePlatform.ts`), and the
**Page** builds the wallet. That platform gives the web host's capabilities the page has, such as
its stores, its pace and its links. Each capability no flow of the page asks for, such as Google
sign-in or an L1 wallet, refuses with `invariant`. A sign-in opens the account's front-core
**Session** over that **Page** (`src/app/session.ts`), with the shared operation and refuel
**Tasks**. Front-core's withdrawal tracker runs too, and finds nothing to track. The **Session**
keeps its records where the page kept the account's activity, and Activity reads the **Session**'s
transfers, links and contacts. A sign-out closes the **Session** before it deletes the data. The
signed-in account is a second **Service**, its deposits a **Task** and its balance a **Query**. In
the app, `createEngineClient` turns the native module into a store that a screen reads with
`useSyncExternalStore`.

### A flow on the bridge

The page's `src/protocol.ts` joins the bridge's types, and each area types its own in a file of
`src/protocol/`: `account.ts`, `payments.ts`, `contacts.ts`, `activity.ts`, `passkeyCreation.ts`,
`lifecycle.ts` and `prefs.ts`. A new flow, such as a withdrawal, adds a file named after it, so two
flows never edit the same lines. `protocol.ts` re-exports every file, and the app imports from it
alone.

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
the app's `src/logic/engineClient/engineClient.ts`), and when they differ it says it can't run the
wallet, as for a page bundled from another build. `ProtocolVersion` types both values, so raising it
fails each side's typecheck until that side is raised too. Raise it for a change that an app built
before it would misread, such as a removed or renamed field or request, or for a field that an app
built after it waits on. A new optional field that no app waits on doesn't need it. Version 2 added
the account's `payment`, which closes a send's sheet and lets a pay sheet ask for the next payment,
so an app of version 2 cannot run on a page that never posts it. Version 3's sign-in waits at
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
seconds, after which the app's client gives `wallet.notReady`. The page then holds the answer until
its wallet has booted. While a sign-in runs, the state carries `signIn`: its `step`, which is
`waiting` for the boot, `finding` the account, `needsTag` while the person gives the account's @tag,
`clearing` another account's data from the PXE or `opening` the account, and `since`, when that step
began. It is gone once the account opens, which `account.openedAt` dates, or once the sign-in fails.
The app's `wayIn` (`src/logic/wayIn/wayIn.ts`) reads both, with the app's own sign-in, as one model
of the way in, from the launch to the first balance.

The phone remembers the last account that signed in, by its @tag and its passkey's credential id, so
a launch can greet it before any passkey. The native module writes it once the page accepts a
sign-in, so the app's JavaScript never chooses which account the phone greets: iOS keeps it in
`UserDefaults`, and Android in the app's `SharedPreferences` (`RememberedAccount.swift`,
`RememberedAccount.kt`). An account with a tag replaces it, an account with none forgets it, and a
refused sign-in leaves it. A sign-out keeps it, and the menu's Forget deletes it. The app reads it
at once, on its first frame. Log in as @tag passes the remembered credential id, so the passkey
sheet offers that passkey alone. Use another passkey passes none, so the sheet offers every passkey
of the domain, another device's included. Android says when it has no passkey of the domain to
offer, and the client words that `passkey.none`. iOS has no such answer, since it offers another
device's passkey instead.

The domain and the salts come from `passkey.json`, which the page's build writes beside the page:
the domain from the web wallet's `VITE_PASSKEY_ENVIRONMENT`, and the salts from passkey-web's
`prfSalts`. The app reads the file from its bundle, so Swift holds no copy of a salt.
`pnpm engine:sync` refuses a page built for a domain that `app.config.ts` does not name.

iOS shows its passkey sheet only for a domain whose `apple-app-site-association` file lists the
app's ID under `webcredentials`, and that the app's entitlement names. That file gives the app full
passkey authority over every account on the domain, as the related-origins file does for a web
origin. Each build of the app names one domain (`APP_VARIANT` in `app.config.ts`): the staging
build, `money.zk.mobile.staging`, names `staging.zk.money`, and the store build, `money.zk.mobile`,
names `auth.zk.money`. Each domain's file lists its build, and staging's lists the store build too.
Both still list the prototype build, `money.zk.mobile-proto`, until no test phone runs it. The
sandbox's passkeys live under `localhost`, which no app can be associated with. Android reads
another file, the domain's Digital Asset Links ([the Android app](./android.md#signing-in)).

The page runs the web wallet's rule for a device that has never held the account
(`src/app/signIn.ts`). The rules are passkey-web's and front-core's, and the page orders them:

1. Each PRF slot gives a candidate master key, behind passkey-web's gates on the answer.
2. The signature recovers to two possible public keys. The account a candidate predicts on Ethereum
   lists the keys installed on it. That list picks the passkey's key and gives the account's whole
   key set.
3. The Registry's record must name the address a candidate derives with that set. The account's name
   is the one the passkey carries, when it hashes to the name that record registered.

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

The page derives a master key from the passkey's PRF output alone. A backup passkey's PRF opens an
envelope that holds the master key, and the page opens no envelope, so a backup passkey finds no
account. An account registered only on a retired rollup finds none either. A refusal is
passkey-web's own error, such as `NoWalletForPasskeyError`, worded for an iPhone.

The page then registers the account in the PXE. Its signer asks the app
([Signing a payment](#signing-a-payment)). A PXE holds one account. When it lists another account,
from a sign-in on an earlier launch, the page has the app forget the store key, deletes its data and
boots the wallet again under a new key before it registers this one. The PXE lists an account once
its registration finished. A page killed halfway through one leaves that account's keys unlisted,
which this check cannot see: the PXE has no call that lists the keys it holds.

The master key stays in the page's memory, and nothing saves it between launches. A reload therefore
signs the account out, though the PXE and the wallet database keep their data until the same account
signs in again or another replaces it. `signOut` stops the PXE, has the app forget the store key,
deletes everything the page keeps on disk, every rollup's store included, and reloads the page. It
needs no booted wallet. It reloads even when the delete fails, and its reply says whether the data
stayed readable.

## The balance

A PXE that never held the account reads a balance of zero until it has three things. The page sets
them up after a sign-in (`src/app/account.ts`):

- the token's immutables, read from its L1 portal and checked against the ones its bridge publishes
  (`portalTokenImmutables`, in front-core);
- the senders the account's notes are tagged by (`setupSipaDiscovery`);
- the account's swept deposits, which the PXE stores again from Ethereum. Storing one is a
  simulation and sends nothing. A deposit is stored on the token of the row it settled on, so a
  Savings deposit is stored too, though the state reports Main's balance alone.

A **Task** replays the deposits every minute with front-core's `scanSipaDeposits` and
`claimSipaDeposits`, and a **Query** reads the balance every 15 seconds. The state's balance says
`complete: true` only while the last pass stored every deposit and the last balance read succeeded.
It says `false` while a pass fell short, and while a swept deposit has not reached L2, when the next
pass comes after 15 seconds. The balance is read again after a deposit is stored and before
`complete` turns true, so a complete figure never predates a stored deposit.

The page publishes nothing. A deposit sent to the account's name waits at its address until a wallet
publishes that address, which the web wallet does and this page does not. Once it is published and
swept, the page's next pass stores it.

## Paying and requesting

A signed-in account can send to a name, make a paylink and make a request link
(`src/app/payments.ts`). A send and a paylink run the web wallet's flows in the account's
**Session**, and each records an **Operation**.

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
- **A request link.** front-core's `mintRequestLink` makes the web wallet's compact Receive code,
  `<wallet>/pay/<name>#…`, which asks for seven days. It carries the account's name and address. It
  sends no transaction.
- **Fees.** A send and a paylink pay through the ClaimFPC, on every network.
- **The TEE signer.** A payment needs the token's co-signer, which a balance does not. The first
  payment connects the **Session**'s TEE signer, and a send and a paylink both wait for it.
- **One payment at a time.** The page runs one payment at a time, and refuses the next while an
  earlier page's **Operation** still runs, because the refusal reads the **Session**'s
  **Operations** (`payment`, in `src/app/engine.ts`). The reply comes when the flow ends, once the
  transaction is in a block or failed. From the moment the **Operation** holds the transaction's
  hash the chain decides, as it does once a web wallet tab may close, so the page holds the app's
  background time only until then. The flow ends the **Operation**, or the **Session**'s settle
  **Task** does for a transaction the flow left to the chain. The settle **Task** fails an
  **Operation** whose transaction the node dropped. The node drops an expired transaction from its
  pool when it adds the next block, so while blocks come the wait ends by the transaction's expiry,
  at most 24 hours after it was made. When an **Operation** ends, the page reads the balance again
  and scans the activity, ahead of their cadence. The sdk holds a send until the one before it is in
  a block, which takes a read once that one has ended. The page hears that wait through the page
  prover's turns, which it gives the sdk (`src/app/sendTurns.ts`), and meanwhile the run's
  `preparing` carries `waitsForLast`.
- **The app follows the payment.** Two Stores hold it. The page's `paymentRun` holds what only the
  page sees (`src/app/paymentStage.ts`): what it pays (`send` or `createPaylink`, the amount and the
  payee's name), the flow it runs, when it began, a paylink's address once the flow names it, and
  its `step`, with `since`, when the step began. Each step starts where the page learns it:
  `preparing` at the request, `passkey` when the account's signer posts the hash, `proving` once the
  signature checks out, and `sending` when the app's native prover replies
  (`src/platform/nativeProver.ts`). A page that proves with bb.js proves inside the PXE, where it
  learns nothing until the **Operation** holds the hash. A run that fails carries the failure, and a
  closed passkey sheet sends nothing and leaves no run. One pure function moves the run, so a
  boundary heard outside its step changes nothing. From the hash on, the payment's **Operation** in
  `operations` says where it stands. The app joins the two (`followPayment`, in the app's
  `src/logic/payment/payment.ts`): the **Operation** is the newest of the run's flow that began with
  the run. The payment is the run's step until the **Operation** holds the hash, then `sent`, then
  `settled` in a block or `failed`, with `during` `sent`, when the **Operation** fails, such as when
  the node dropped it or it reverted in its block: a reverted payment never reads Sent. When five
  minutes pass with the **Operation** still `sent`, by the app's clock, the payment is `settled`
  with `inBlock` false, so Wallet can say no block has it yet, and it moves on once the
  **Operation** ends. A payment that fails before the hash is `failed` with the step it failed in.
  The page posts no balance with an ending, so for one poll the app can show `settled` beside the
  figure from before the payment.
- **The wallet database keeps each payment.** The page's scan stores the account's transfers, and
  front-core's `rebuildPaylinks` recovers each link the account made, address included, from the
  chain with the master key (`src/app/activity.ts`). Activity lists both.
- **`<wallet>` is the network's web wallet** (front-core's `walletBaseUrl`). `VITE_LINK_ORIGIN`
  names another, such as a local one for the sandbox.

On the sandbox, a scripted run in a browser has the page send to another account's name, make a
paylink that the web wallet claims and make a request link that the web wallet opens, with a virtual
passkey standing in for iOS. On staging, an iPhone has signed in, paid and made paylinks with the
app, and a Pixel 7a has signed in and paid ([the Android app](./android.md#signing-in)).

## Creating a passkey

`createPasskey` creates a passkey for a name and holds what it derives from in the page, for the
account that follows. It registers nothing, and the page refuses it once an account has signed in.
The rules are the web wallet's: the page runs passkey-web's `runPasskeyCreation` on a phone, which
checks the route, the provider and the backup flag, and reads the PRF again when the creation gave
none. Only the ceremony underneath is the app's (`src/platform/passkeyCeremony.ts`), so no rule has
a second copy.

- **The app asks, during a sign-up the user confirmed.** A screen sends `createPasskey` through
  `requestCreating`. While that request runs, `PasskeyCreator.swift` lets the page ask for one
  passkey within two minutes, and then lets it read that passkey's PRF once. It refuses any other
  time, while the app is not in front, and a read of any other passkey.
- **The page writes the passkey's name and handle, and nothing else.** The handle carries the name,
  as the web wallet's does, so a sign-in on any device reads it back. Swift picks the challenge, and
  the domain and the salts come from `passkey.json`, as for a sign-in. iOS asks for user
  verification, because a PRF read without it is another secret.
- **The PRF outputs go from Swift to the page**, as the reply to the page's own message, and never
  through the app's JavaScript. iOS hands back the attestation object, and the page reads the new
  key, its flags and its provider's id from it with passkey-web's parsers.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Swift keeps the new
  passkey's id as the one that signs, as a sign-in does. The page creates one only while no account
  is signed in, so the id of a signed-in account's passkey never changes.
- **A closed sheet creates nothing.** The request ends as `aborted`. A sheet closed at the read ends
  it the same way, after iOS saved the passkey. Any failure after iOS saved the passkey carries
  `passkeyWritten`, so a screen can say a passkey was saved, as passkey-web's refusals do.
- **iOS creates a passkey on this phone alone**, through
  `ASAuthorizationPlatformPublicKeyCredentialProvider`. The app offers no security key, and
  passkey-web's phone route refuses a passkey another device made. If iOS gives no PRF output at
  creation, the read asks for Face ID a second time.
- **A sandbox build replays a recording.** iOS cannot ask under `localhost`, so
  `createPasskeyFromRecord` takes a `RecordedCreation`: the handle, iOS's answer and the read. Like
  a recorded sign-in, it must come from a passkey to throw away. A release build refuses it.

No screen creates a passkey yet. A test build on an iPhone, with a button added for the test, and a
debug build on a Pixel 7a, called through its debugger, have each created one. Both phones gave the
PRF outputs at creation, so the second read has not run on a phone. A failed creation leaves the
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
  iOS for it alone. The page never names a passkey. Swift forgets the id whenever a page loads,
  which a sign-out and a page whose process ended both lead to.
- **The page checks the answer** before it proves anything (`src/app/signer.ts`): the signature is
  the account's key's, by passkey-web's `signatureMatchesKey`, and it is over the hash the page
  asked for.
- **Swift cannot read what the hash pays.** The page builds it, so the passkey sheet approves
  whatever the bundled page built for the request the user confirmed.
- **A closed sheet sends nothing.** The request ends as `aborted`, the page's `paymentRun` empties,
  and the pay sheet returns to its form with no message.
- **A sandbox build cannot pay.** It signs in with a recorded answer, and a recorded answer cannot
  sign a new hash.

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

In the app, `ChonkProver.swift` writes the steps to a file and calls the framework's one function on
a thread with an 8 MB stack, the size barretenberg's command line proves on. It returns the proof in
the two forms the PXE takes.

- **The steps are the transaction's private inputs.** Their file is unreadable while the phone is
  locked, and is deleted when the proof ends. A launch deletes the file of a proof that a killed app
  left behind.
- **The CRS is downloaded.** It sits in the app's caches, which iOS may empty, and the prover
  fetches what a proof needs over plain HTTP. It checks what it downloads against hashes built into
  the framework before it keeps it. Later proofs read the kept copy unchecked.
- **The phone's memory picks the mode.** A phone that reports under 3 GiB of memory proves in the
  framework's low memory mode, and any other in normal mode (`ChonkProver.swift`). A phone sold with
  3 GB reports less, so it takes low memory mode. The app chooses once, because a low memory proof
  changes the framework's allocator and its memory budget for the rest of the process.
  [The prover's doc](./native-prover.md#parity-test) has each mode's measurements.
- **Low memory mode writes a proof's data to files in the app's temp folder**
  ([what that costs](./native-prover.md#what-the-pin-costs-and-when-it-goes)). The app refuses to
  start a low memory proof with under 1 GiB free on disk at that moment. The figure is a guess. It
  goes if the framework's wrapper sets barretenberg's `storage_budget`, which could turn a full disk
  into an error.
- **The framework is built from code upstream has not approved.**
  [Its pin](./native-prover.md#the-pin) is ahead of the v6 release for low memory mode alone. So
  every native proof runs that code over the transaction's private inputs, and a phone in normal
  mode does so for a benefit it does not take.
- **A proof pauses once the app's background time runs out.** The app holds about 30 seconds of it
  while a proof runs ([Leaving the app](#leaving-the-app)). Then iOS suspends the app, and the proof
  goes on when the app returns. It is lost if iOS ends the app first.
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
could sign one. An iPhone 16 Pro has proved them natively with a staging build since 2026-11-15. One
proof there took about 4 seconds, read from the app's file dates, because that build came before the
proof log above.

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
contacts, as in a new browser.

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

The app still refuses to sign in on mainnet (`src/logic/passkey/passkey.ts`).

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
  from the request until its **Operation** holds the transaction's hash, not until the block. The
  node may not have the transaction yet then. If iOS ends the app before the node has it, the
  transaction is lost and the **Operation** fails. A native proof holds a task of its own in Swift.
  No background mode is needed, so `app.config.ts` does not change.
- **The time is short.** iOS gives about 30 seconds once the app leaves the foreground. That covers
  a short trip out of the app, not a bb.js proof or a slow node, so the person still needs to keep
  the app open.
- **When the time runs out**, iOS calls the task's expiration handler. Swift ends the task and calls
  `lifecycle` with `expired`, which the page hears when it next runs. The page marks the work that
  was running as interrupted and aborts the `expired` signal `backgroundWork` gave it, so a record
  of that work can say so. The work goes on if the app returns.
- **The state says what runs.** `EngineState.busy` lists the work that needs the app open, `send` or
  `createPaylink`, and `interrupted` once iOS ended its time while that work ran. `interrupted`
  stays until the work ends, when the **Operation** holds the transaction's hash, and Android sets
  it too when its service's time runs out. The app asks nobody to keep it open while a payment runs:
  the pay sheet and Wallet draw only `interrupted`, as a line that the payment paused while the app
  was in the background and goes on now that it is open. The leave notice that would ask, #4146 on
  iPhone and #4149 on Android, is parked until the core works on both platforms.
- **The page listens to the app, not to `visibilitychange`.** By WebKit's source, a web view in a
  window is visible only while its app is out of the background, so the page's own
  `visibilitychange` should follow the app. Nobody has watched it on a phone, and the event can come
  after iOS has suspended the page, so the app tells the page instead.
- **The web view's process is WebKit's to run.** A native proof runs in the app's process, which the
  background task keeps running. Proving with bb.js, and sending, run in the web view's process. By
  WebKit's source, WebKit keeps that process running while a request from the app is in flight,
  which a payment is, and asks iOS for the app's background time itself. Nobody has watched either
  on a phone.

On 2026-11-17, a release build on Théo's iPhone 16 Pro passed three trips out of the app: a payment
with 5 to 10 seconds away, a payment with about a minute away, past the 30 seconds, and an idle
minute away. Only the outcomes were seen: the page's `busy` state and the prover's log lines were
not.

Android does the same in `AppLifecycle.kt`, with a foreground service in place of the background
task. Android gives that service about 3 minutes once the app leaves, and a Pixel 7a has run it
([the Android app](./android.md#leaving-the-app)).

## Settings

Settings opens from the menu, over Wallet (`src/views/SettingsScreen/SettingsScreen.tsx`). Its head
shows the account's avatar and its @tag, without the domain. Three groups follow:

- **Appearance**: Theme, which is System, Light or Dark, and Background, which is Flat, Film or
  Fine. System follows the phone, as the app did before Settings. Flat is the page's plain color.
  Film and Fine lay a still grain over the page and over the top bar once the page scrolls
  (`Backdrop` in the design system). Tiles, controls, menus and sheets stay flat, in colors set
  against the grain's average (design-core's `surface-*-film` and `surface-*-fine` tokens). A phone
  that kept no choice follows its own theme, over Film.
- **Privacy**: Hide balance, the same choice as the eye beside Wallet's balance, which the page
  keeps in its settings.
- **About**: the network the page's state names; the version, which is the app's version and build
  number from its bundle (`CFBundleShortVersionString` and `CFBundleVersion` on iOS, the package's
  `versionName` and `longVersionCode` on Android) and the time the wallet page was built; FAQs,
  Follow us on X, Terms and Conditions, and Privacy Policy, which open in the browser. The way-in
  sheet links the same Terms and Privacy Policy (`src/logic/legal/legal.ts`).

The phone keeps the theme and the background as one JSON object, beside the remembered account: iOS
in `UserDefaults` under `money.zk.wallet.appearance`, and Android in the module's
`SharedPreferences` under `appearance` (`AppearanceChoice.swift`, `AppearanceChoice.kt`). The app
reads it at once and shows it before its first frame (`src/logic/appearance/appearance.ts`): the
theme through React Native's `Appearance.setColorScheme`, which restyles the whole app at once,
status bar included, and the background through the design system's `setBackground`. A pick shows at
once and outlives a relaunch.

A launch takes the theme before React Native draws. On iOS the module sets the window's style as
React Native makes its root view (`AppearanceAppDelegateSubscriber.swift`), so the held launch
screen already shows in it. On Android the activity takes AppCompat's night mode before its
`onCreate` (`LaunchScreen.kt`), and from Android 12 the app's night mode through `UiModeManager`,
which the system's splash screen takes from the next launch on.

The launch screen is one flat color per theme, design-core's `surface-launch`: #1C1C1E dark and
#FCFCFC light, which iOS's storyboard and Android's splash both read from
`assets/LaunchBackground.colorset`. It sits among the pages of the three backgrounds, so the step to
Wallet stays small whichever background the person picked.

## The demo

App Review has to walk the app without an account, a passkey or funds, so every build carries a
demo: a sample account served from the app's memory (`packages/mobile/src/logic/demo/`). It is a
second `EngineClient`, `createDemoEngineClient`, which answers every request the screens make, so
each screen runs on it unchanged.

- **Opening it.** On any way-in sheet while nobody is signed in and no sign-in runs, press and hold
  the sheet's title for 2 seconds, then let go. Those are the first run's Money that moves
  privately, Welcome back, No wallet for this passkey, and Android's No zk.money passkey on this
  phone, so a reviewer who tapped Log in first still finds it. The phone taps once when the hold
  registers, and the demo opens as the finger lifts, because a sheet taken down under a touch leaves
  iOS to drop the next tap. Nothing on screen shows the hold, so the App Review notes and Play's App
  access answer describe it. `DEMO_ENTRY` in `demoEntry.ts` picks the gesture, and
  `{ kind: "link" }` swaps it for a Try the demo link. A signed-in account, or a sign-in on its way,
  never reaches it (`offersDemo`). It asks the page nothing more, though the sheet itself shows only
  once the page's first state has named its network.
- **Leaving it.** Leave the demo is in the menu, in place of Log out and Forget. `App.tsx` drops the
  demo's client, and Root starts again on the wallet page. It shows the way-in sheet and waits for a
  tap, rather than asking the remembered account's passkey by itself. A relaunch also starts outside
  the demo.
- **What says it's a demo.** A Demo pill at the top of every page, a notice on Wallet, the pay
  sheet's pill and note, the simulated passkey step ("In the real app, your passkey approves this"),
  and the notes on a demo paylink and request link and the text they share, a paylink shared again
  from Wallet, Activity or its detail sheet included. Settings' Network reads Demo.
- **What it can't reach.** The demo's client takes no native module, so it can't ask for a passkey
  or a signature, touch the phone's storage or reach the network. Its payments run on timers, and
  payments to @unlucky-lou fail on purpose. Its links point at `demo.invalid`, which resolves
  nowhere, and carry no name or address. Settings changes the look in memory alone, and the phone's
  own look returns on leaving. The phone's remembered @tag stays as it was. `demoEngine.test.ts` and
  `demoEntry.test.ts` check each of these.
- **The real page still boots** at launch, as it does for anyone who opens the app. It holds no
  account while the demo runs, and the demo sends it nothing.

## The store build's settings

`packages/mobile/app.config.ts` holds what App Store Connect checks on each upload. `ios/` is
generated from it, so `expo prebuild` runs again after any change.

- **Two builds.** `APP_VARIANT` picks one when `ios/` or `android/` is generated. `store` is the App
  Store build, `money.zk.mobile`, on production's passkey domain. `staging`, the default, is
  `money.zk.mobile.staging` on staging's. Both show the name zk.money on the home screen, so on a
  phone only their IDs tell them apart. The IDs differ on both platforms, so both install on one
  phone, and App Store Connect takes only the store build under the store record.
- **Version and build number.** `version` is the version the store shows: 0.0.1 for the first
  release, as the team chose on 2026-11-19, raised by hand for each one after. `ios.buildNumber` is
  the minute, in UTC, of the `expo prebuild` that wrote `ios/`, as `YYYYMMDDHHMM`. App Store Connect
  refuses a build number it already has for a version, so each upload comes from its own
  `expo prebuild --clean`, and two prebuilds a minute or more apart never collide.
  `android.versionCode` is the same minute counted from 1970, because Google Play caps it at
  2,100,000,000 ([Google Play](./android.md#google-play)).
- **No custom URL scheme.** Expo adds the bundle ID as one to every build. `ios.infoPlist` sets
  `CFBundleURLTypes` to an empty list, which keeps Expo's out of the Info.plist: a paylink's
  fragment is a bearer secret, and any app can claim a custom scheme
  ([What the app does](#what-the-app-does)).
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
  listing's 512 icon and 1024 by 500 feature graphic are in `store/`, which no build reads.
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
  ([Describing use of required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)).
  - The app's manifest, from `ios.privacyManifests`, declares disk space for `E174.1`:
    `ChonkProver.swift` reads the free space before a low memory proof and refuses one under 1 GiB.
    When `pod install` runs, React Native adds its own entries and those of each pod that ships a
    manifest in its `resource_bundles`.
  - The `WalletEngine` pod ships the same declaration, in
    `modules/wallet-engine/ios/PrivacyInfo.xcprivacy`.
  - The prover framework carries `packages/mobile-prover/src/PrivacyInfo.xcprivacy`, which declares
    file timestamps for `C617.1`: barretenberg calls `stat` and `fstat` on the cached CRS files in
    the app's caches folder (`get_bn254_crs.cpp`). Its build refuses a slice that imports a
    required-reason C function whose category the manifest does not declare, and `pnpm prover:sync`
    refuses a framework without a manifest ([the native prover](./native-prover.md#build)).
  - Each manifest says the app tracks nobody and collects no data type. The team chose on 2026-11-18
    to keep that for now, so the page's requests to the node, the L1 RPC and the account service
    count as no collected data, and the App Store's privacy answers must agree with it.
  - Xcode's privacy report on an archive, and the email Apple sends after an upload, are the checks
    that these declarations are complete. Neither has run.

## What the app does

The app boots the PXE against the node its config profile names. Its screens copy the web wallet's
phone layout, with its font, colors, icons and words, and show only what the page can do.
Withdrawals and notifications have no place on screen, and a deposit shows only as a row of
activity. The page's state picks the screen (`src/logic/screen/screen.ts`):

- **Wallet, before the account opens.** The shell and Wallet draw from the launch's first frame, as
  skeletons: a block for the balance, Receive and Send disabled, and skeleton rows of activity. The
  menu's button shows the remembered account's avatar, or the brand tile on a phone that remembers
  none, and the search takes no typing. A launch that remembers an account asks for its passkey at
  once, while the wallet boots, once the page's first state has named a network that can sign in. A
  notice under Receive and Send says where the way in stands and changes in place: the wallet
  starting, the boot unable to reach the network, the passkey awaited, finding the account (with the
  time it has taken once the network is slow), clearing another account's data, opening the account,
  then syncing the wallet (with the time it has taken on a long first sync). Receive opens once the
  account does, Send once the balance is read, and the skeletons cross-fade into the balance and the
  rows. The app's own sheet rises over Wallet only when the way in waits on the person
  (`src/views/WayInSheet/WayInSheet.tsx`): Welcome back, with Log in as @tag, Use another passkey
  and Not @tag?, before anyone asked and after the passkey sheet closed; No wallet for this passkey,
  with Try again; Enter your @tag, with Continue and Cancel, for a passkey that carries no @tag; and
  on a phone that remembers no account, Log in and Create an account, or Android's no zk.money
  passkey on this phone. Not @tag? offers Create an account and Forget @tag. Create an account says
  the app can't create one yet. The log-in buttons are disabled in a build that cannot sign in.
  `src/logic/walletFirst/walletFirst.ts` maps the way in to what Wallet shows.
- **The shell**, once an account is signed in: the web wallet's phone header and page, with the
  platform's own tab bar (`src/views/Shell/Shell.tsx`). The header's search looks a name up as the
  user types, and a name that can be paid opens the pay sheet. The menu holds [Settings](#settings),
  Forget and Log out. Log out asks first and keeps the menu up until the page has signed out.
  Android's back key closes the menu before the page under it, except while it signs out. It asks
  the web wallet's question, without the web wallet's warning that a transaction is still being
  sent. The page's last state shows the account until its reload, so the shell waits for that. When
  the delete failed, the Welcome back sheet says the data stayed. The menu's button is the account's
  avatar.

The tab bar holds the redesign's two tabs, Wallet and Activity. Each tab holds a stack of pages, the
platform's own (`PageStack`, a UINavigationController on iOS). Receive, Send and Settings open over
Wallet, and Contacts and a contact's page open over the page they were opened from, in that page's
tab. A page opened over another slides in over it, and the page under it stays as it was. A page
goes back with its back button, a swipe from the left edge on iOS, which the page follows and which
falls back when it stops short, and Android's back gesture or key. A tab's own page has nowhere to
go back to. Back waits while a sheet is open, which takes the swipe and the back key itself, as
while a payment waits for its passkey or before a new paylink is shared, while the account signs
out, and before an account has opened. Android's back closes the menu first, and the swipe waits for
the menu (`src/logic/stack/stack.ts`). A tab's page mounts the first time the tab opens. Leaving a
page discards what it held, such as Receive's amount and note. Activity's page stays while the
account is signed in:

- **Wallet**: the balance, with Receive and Send, and the three newest rows of activity, or of what
  is pending, with View all. Send waits for the first balance read. The balance is in dollars,
  floored to the cent, as the web wallet shows it. The page says so while a deposit may be missing
  from the figure. The eye beside it hides the balance as dots, here and on the pay sheet, and the
  phone keeps that choice.
- **Receive**: the redesign's Receive page. It makes a request link for the amount, or none for any
  amount, and the note as the user types, and shows it as a code with Share and Copy link. An
  account whose passkey carries no name cannot ask.
- **Send**: Send a paylink, for someone not on zk.money, and the recent zk.money users, with View
  all, which opens Contacts with its own search. A full @tag typed in Send's search finds the user,
  in the book or the registry, and Send pays them. A contact's page shows the transfers with them as
  a chat, with Send. It adds someone new to the book, and renames or deletes a saved contact.
- **Activity**: the account's transfers, the links it made and its deposits, filtered by kind and
  grouped by day. A row opens the transaction's detail sheet, which shares and copies a link the
  account made.

A send to a name and a paylink open the web wallet's pay sheet (`src/views/PaySheet/PaySheet.tsx`):
an amount within what is available and a note, then the wait, which names the payment and the step
the page posts: Preparing, then the passkey. A send's sheet closes once the passkey has answered,
and Wallet carries the payment from there (`src/views/PaymentNotice/PaymentNotice.tsx`,
`src/logic/payment/payment.ts`). A row leads its activity, `@tag · Proving privately · Now`, until
the page lists the transfer itself. A notice under Receive and Send names the step, Proving
privately or Sending, and says Sent to @tag for a few seconds once the payment is `sent`, then goes.
In a block, the row reads as the transfer's. When five minutes pass with no block, the notice says
the payment is not confirmed yet and that new payments wait until it is, and the page goes on
watching it. A payment that fails once Wallet carries it turns the notice into the failure, with Try
again, which opens the sheet to the same @tag, and the row reads Failed. A failure before the
passkey has answered shows on the sheet's form. A paylink's sheet shows each step until its
**Operation** holds the hash, then the link, which the flow named earlier, with Share and Copy
paylink. Leaving a paylink that was never shared or copied asks first. Its words still say the app
won't show the link again, though Activity lists it once the page has rebuilt it from the chain.
After 20 s of Preparing, the sheet says it is taking longer than usual, with the time counting up.
While the sdk holds the payment for the last one's block (`waitsForLast`), the sheet says instead
that it is waiting for the last payment to land. Send stays on while a payment waits for its block,
but the page takes no payment until the last one has landed
([Paying and requesting](#paying-and-requesting)), so a payment confirmed before then waits on its
sheet, which says it is waiting for the last payment to land. The sheet can still close then, and
nothing is sent, but an X tapped in the moment the payment goes leaves the sheet up, since the
passkey is about to ask. It asks the page for the payment once, when the last payment is in a block,
and while the app is in front, since the passkey asks only in front: if the last payment landed
while the app was away, the payment goes when the app returns. When the last payment fails while
this one waits, the sheet holds it instead and says the last payment didn't go through, with Send
anyway, which asks for it once the app is in front, and Cancel. Wallet keeps that failure meanwhile.
A payment confirmed after the last one had already failed goes at once. Its two minutes for the
passkey ([Signing a payment](#signing-a-payment)) start then (`queuePayment`, in
`src/logic/payment/payment.ts`). The line under the amount, "Available", shows what can be spent:
while the last payment waits for its block, past the five minutes too, that line, Max and the amount
check take the payment off the balance, so a payment confirmed then fits what it leaves
(`spendable`). VoiceOver hears the wait for the last payment, a payment held after it failed, the
passkey's step, the result and a failure, and with Reduce Motion on the light along the notice's
foot does not show.

A sandbox build cannot ask for a passkey, so a development build of one signs in with a test
passkey's recorded answer, which it reads from `EXPO_PUBLIC_TEST_PASSKEY`
([how to set it](../../packages/mobile/README.md#sign-in-on-a-sandbox-build)). The page takes a
recorded answer as it takes a fresh one, because it never picks the challenge. The answer holds the
PRF outputs that derive the account's master key, so it must come from an account to throw away. The
app uses it only when iOS cannot be asked (`src/logic/passkey/passkey.ts`). A release build never
reads the variable, so a release build of a sandbox page cannot sign in. No build signs in on
mainnet yet ([Where keys rest](#where-keys-rest)).

These are not built:

- **Creating an account.** The app can create a passkey ([Creating a passkey](#creating-a-passkey)),
  but no screen asks for one, and nothing opens an account with it yet. Create an account, on the
  sheets that offer it, says so.
- **The rest of the Session's Tasks.** The account's **Session** runs only the operation and refuel
  **Tasks** and an idle withdrawal tracker. Requests, withdrawals, Savings moves, upgrades and the
  other domains of the web's **Session** have no **Tasks** in the page. The page keeps its own
  transfer scan, link sweep and deposit replay.
- **A request sent to a name.** The web wallet delivers one to the other wallet over XMTP. The page
  has no XMTP client: the web wallet's sits in `web-wallet/src`. That client registers a new
  installation in the account's XMTP inbox whenever it starts without its local database, and
  revokes the inbox's oldest once the inbox holds ten. The page deletes its data at every sign-out,
  so each sign-in would register one. A request from the app is a link.
- **Taking a link back.** Activity lists the links an account made, but the app takes none back.
- **Short request links.** A request link from the app is the whole code, where the web wallet can
  announce a short one.
- **Paylink deep links.** A paylink's fragment is a bearer secret, and iOS does not reserve a custom
  URL scheme for one app. Expo registers the bundle id as such a scheme in every build, so the app's
  config drops it ([The store build's settings](#the-store-builds-settings)). Paylinks must open the
  app through universal links only, and the app must ignore a URL that arrives on a custom scheme.
  Links that open the app, #4053 on iPhone and #4174 on Android, are parked until the core works on
  both platforms.

## What the page repeats from the web wallet

The page may not import `web-wallet`, so it repeats three small pieces of it:

- the Vite glue in `vite.config.ts`: the node polyfill resolve fix and the sqlite runtime assets;
- the two shims in `src/shims`, for a native KZG addon and `node:module`;
- `src/platform/pxeStore.ts`, which opens the PXE's store as the web wallet's `createPxeStore` does.

A package below both fronts should own them, beside `passkey-web`.

It also orders shared rules its own way in two places, where the web wallet's ordering lives in
`web-wallet/src`:

- `src/app/signIn.ts` is the fresh-device branch of the web wallet's `enterOnce`
  (`features/onboarding/oxideOnboarding.ts`), with the catalog's account factories as
  `features/registration/oxideGenerations.ts` lists them;
- `src/app/account.ts` reads the deployment's facts as `app/pageChain.ts` does, builds the identity
  catalog as `oxideGenerations.ts` does, and derives the deposit keys and wires the scan as
  `features/deposit/sipaRail.ts` and `sipaTasks.ts` do, without the parts that publish or that a
  screen watches.

A rule that changes in front-core or passkey-web reaches both fronts. A step the web wallet adds to
its own ordering does not reach the page. The page's bundle is also larger than it needs to be,
about 80 MB: the page imports front-core through `./headless`, which re-exports all of front-core's
React-free code, so importing its **Service** and **Store** brings in all of that.
