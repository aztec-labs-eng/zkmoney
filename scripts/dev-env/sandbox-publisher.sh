#!/usr/bin/env bash
# Sourced before starting Aztec. Account 0 belongs to the sandbox deployer/relayer; giving the
# sequencer its own prefunded Anvil account prevents nonce races during portal rolls. These are
# public Anvil test credentials, never suitable for a live network. Preserve explicit overrides.
SEQ_PUBLISHER_PRIVATE_KEYS="${SEQ_PUBLISHER_PRIVATE_KEYS:-${SEQ_PUBLISHER_PRIVATE_KEY:-$(cast wallet private-key 'test test test test test test test test test test test junk' 9)}}"
export SEQ_PUBLISHER_PRIVATE_KEYS
