# Flow Benchmark Results

Generated: 2026-08-13 07:32:29

## Summary

| Flow | Function | Total Gates | Kernel Inner # | Largest Circuit | Circuit Gates | L2 Gas | DA Gas | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |
|------|----------|-------------|----------------|-----------------|---------------|--------|--------|--------|------------|-------------|--------------|---------------|
| transfer | subscribe_with_name_claim[account_setup,oxide_token.transfer,oxide_token.publish_da] | 1117211 | 0 | ClaimFPC:subscribe_with_name_claim | 220348 | 747400 | 7232 | 7623480000000 | 13 | 7 | 14 | 1 |
| transfer | sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da] | 695305 | 0 | OxideToken:transfer | 161791 | 640800 | 3744 | 6536160000000 | 9 | 4 | 8 | 1 |
| transfer | sponsor[authorize_intents,test_token.transfer] | 635099 | 0 | private_kernel_inner_3 | 157585 | 688700 | 4512 | 7024740000000 | 11 | 6 | 7 | 1 |

## Gate Count Details

### transfer: subscribe_with_name_claim[account_setup,oxide_token.transfer,oxide_token.publish_da]

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | ClaimFPC:subscribe_with_name_claim | 220348 |
| 2 | ObsidionAccountAlphaTest:entrypoint_setup_intents_only | 55489 |
| 3 | OxideToken:transfer | 161791 |
| 4 | private_kernel_init_3 | 116601 |
| 5 | ObsidionAccountAlphaTest:verify_private_authwit | 6695 |
| 6 | HandshakeRegistry:non_interactive_handshake | 20082 |
| 7 | HandshakeRegistry:non_interactive_handshake | 20082 |
| 8 | private_kernel_inner_3 | 157585 |
| 9 | HandshakeRegistry:non_interactive_handshake | 20082 |
| 10 | OxideToken:publish_da | 40844 |
| 11 | private_kernel_inner_2 | 115562 |
| 12 | private_kernel_reset_tail | 138803 |
| 13 | hiding_kernel | 43247 |
| | **TOTAL** | **1117211** |

### transfer: sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | ClaimFPC:sponsor | 20171 |
| 2 | ObsidionAccountAlphaTest:authorize_intents | 51591 |
| 3 | OxideToken:transfer | 161791 |
| 4 | private_kernel_init_3 | 116601 |
| 5 | ObsidionAccountAlphaTest:verify_private_authwit | 6695 |
| 6 | OxideToken:publish_da | 40844 |
| 7 | private_kernel_inner_2 | 115562 |
| 8 | private_kernel_reset_tail | 138803 |
| 9 | hiding_kernel | 43247 |
| | **TOTAL** | **695305** |

### transfer: sponsor[authorize_intents,test_token.transfer]

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | ClaimFPC:sponsor | 20171 |
| 2 | ObsidionAccountAlphaTest:authorize_intents | 51591 |
| 3 | TestToken:transfer | 86798 |
| 4 | private_kernel_init_3 | 116601 |
| 5 | ObsidionAccountAlphaTest:verify_private_authwit | 6695 |
| 6 | HandshakeRegistry:validate_handshake | 6804 |
| 7 | HandshakeRegistry:validate_handshake | 6804 |
| 8 | private_kernel_inner_3 | 157585 |
| 9 | private_kernel_reset_tail | 138803 |
| 10 | hiding_kernel | 43247 |
| | **TOTAL** | **635099** |

