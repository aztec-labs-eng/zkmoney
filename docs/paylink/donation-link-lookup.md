# Donation link lookup outside the Aztec client

`lookUpDonation` in `packages/sdk/src/services/paylink/link/donationLookup.ts` reads a donation link for the donation card on `desktop-download-web`. It re-derives the link's siloed log tag with `@zkpassport/poseidon2` rather than calling the Aztec client. This is an exception to the rule against copying `@aztec/*` logic (AGENTS.md, "don't copy oxide/aztec logic to work around a boundary").

## What is copied

Three Poseidon2 hashes that the Aztec client computes in `linkLocator.ts`:

- the link secret, `poseidon2HashWithSeparator([kind, seed], SECRET_SEPARATOR)`;
- the link tag, `poseidon2HashWithSeparator([secret], TAG_SEPARATOR)`;
- the siloed first field, `computeSiloedPrivateLogFirstField(locator, tag)` from `@aztec-labs/stdlib/hash`, with the protocol's `DomainSeparator.PRIVATE_LOG_FIRST_FIELD` written out as a constant.

It also writes out the pinned LinkLocator's address, which the client derives from the pinned artifact. The lookup therefore reads only the pinned locator class, where the wallet's `resolveShortDonation` reads every class the deployment has had.

## Why

`@aztec-labs/foundation`'s Poseidon2 runs through `@aztec-foundation/bb.js`, so any call to the client's hashes loads the Barretenberg WebAssembly. The card is a static page X frames as a Player Card: it must open fast in a small iframe, and it only needs one tag and one JSON-RPC read. The Aztec client offers no hash entry point without Barretenberg, so the card would carry several megabytes it uses for three hashes.

## What guards drift

`packages/sdk/test/services/paylink/link/donationLookup.test.ts` derives a fixed seed's tag both ways and requires both to equal the value the client gave when the lookup landed: through the client (`linkSecret`, `linkTag`, `computeSiloedPrivateLogFirstField`) over the bundled locator's address, and through `pinnedLinkLogTag`. It also checks `PINNED_LINK_LOCATOR_ADDRESS` against the address the client derives, and that the bundled class is the one `packages/contracts/pinned/pins.json` records. A change to the protocol's separator, the client's siloing or the pinned class fails that test.

## Removal

The wallet team owns this exception. It goes when `@aztec-labs/foundation` or `@aztec-labs/stdlib` exports Poseidon2 and the private-log siloing through a subpath that loads no Barretenberg: `lookUpDonation` then calls that subpath, and the constants above go with it. A re-pin of the LinkLocator class (docs/conventions/pinned-contracts.md) also needs this lookup updated, and the parity test fails until it is.
