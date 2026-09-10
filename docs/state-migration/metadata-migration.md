# Funded metadata migration

`updateMetadataSIPAImplementation` is optional in manifest parsing; preparing a metadata migration requires it and rejects a destination whose factory does not serve that implementation for the destination portal and intent 3.

`prepareMetadataUpdate` in sdk encodes the destination's `UserRecord` from the wallet's destination address, stealth public key, and resolver operator. It never reads or converts the old metadata record. The current destination controller supplies the expected state hash, including zero for an absent record. The wallet binds the live metadata registry, controller, destination rollup, NamePortal, FPC recipient, deposit commitment, and recovery commitment before asking for consent. Registry and state changes during signing or before submission require preparation again.

`signMetadataConsent` in front-core signs the digest produced by Oxide's `metadataUpdateDigest` followed by `oxideAccountPersonalSignDigest`. It reads the registered account's installed keys. Bootstrap signing is available only while that account has no installed passkey and the wallet's bootstrap key matches its owner. Passkey signing matches both public-key coordinates, uses the installed key's index, and delegates the assertion to the platform. Cancellation and unavailable passkeys never fall back to bootstrap. This is a metadata consent signature, not a UserOperation.

Preparing quotes the funded SIPA's deployed `depositFee` plus the destination portal's `FPC_FUNDING_CUT` (`quotedDepositFee`) rather than assuming a default. Settlement requires funding above that fee. The funded SIPA and public metadata update execute in one L1 transaction and are publicly linkable. Preparing the adapter does not consume FPC sponsorship or submit a transaction.

## Validation

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation. They do not establish that the complete ClaimFPC batch fits or that a relayer has discovered and settled it. Those require the transaction and integration fixtures in the subsequent wallet PRs.
