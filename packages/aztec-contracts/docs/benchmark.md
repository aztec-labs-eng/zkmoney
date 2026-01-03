### entrypoint_lazy

test/account/lazy.test.ts > E2E obsidion account setup > transact with token

================================================================================ EXECUTION PROFILE:
[ 'transfer_private_to_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐ │ ID │ Method │ Gate Count │
├─────┼──────────────────────────────────────┼─────────────┤ │ 1 │ ObsidionAccount:entrypoint_lazy │
102609 │ │ 2 │ private_kernel_init │ 53128 │ │ 3 │ EcdsaK256Module:validate_lazy │ 51235 │ │ 4 │
private_kernel_inner │ 107186 │ │ 5 │ SponsoredFPC:sponsor_unconditionally │ 5609 │ │ 6 │
private_kernel_inner │ 107186 │ │ 7 │ Token:transfer_private_to_private │ 72778 │ │ 8 │
private_kernel_inner │ 107186 │ │ 9 │ private_kernel_reset │ 116309 │ │ 10 │ private_kernel_tail │
94439 │ │ 11 │ hiding_kernel │ 41148 │ ├─────┼──────────────────────────────────────┼─────────────┤
│ │ TOTAL │ 858813 │ └─────┴──────────────────────────────────────┴─────────────┘
================================================================================

### entrypoint_with_intent_lazy

================================================================================ EXECUTION PROFILE:
[ 'deposit_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐ │ ID │ Method │ Gate Count │
├─────┼──────────────────────────────────────┼─────────────┤ │ 1 │
ObsidionAccount:entrypoint_with_intent_lazy │ 108319 │ │ 2 │ private_kernel_init │ 53128 │ │ 3 │
EcdsaK256Module:validate_lazy │ 51235 │ │ 4 │ private_kernel_inner │ 107186 │ │ 5 │
SponsoredFPC:sponsor_unconditionally │ 5609 │ │ 6 │ private_kernel_inner │ 107186 │ │ 7 │
Deposit:deposit_private │ 5945 │ │ 8 │ private_kernel_inner │ 107186 │ │ 9 │
Token:transfer_private_to_private │ 72778 │ │ 10 │ private_kernel_inner │ 107186 │ │ 11 │
ObsidionAccount:verify_private_authwit │ 6419 │ │ 12 │ private_kernel_inner │ 107186 │ │ 13 │
private_kernel_reset │ 125079 │ │ 14 │ private_kernel_tail │ 94439 │ │ 15 │ hiding_kernel │ 41148 │
├─────┼──────────────────────────────────────┼─────────────┤ │ │ TOTAL │ 1100029 │
└─────┴──────────────────────────────────────┴─────────────┘
================================================================================

### entrypoint

================================================================================ EXECUTION PROFILE:
[ 'transfer_private_to_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐ │ ID │ Method │ Gate Count │
├─────┼──────────────────────────────────────┼─────────────┤ │ 1 │ ObsidionAccount:entrypoint │
109110 │ │ 2 │ private_kernel_init │ 53128 │ │ 3 │ EcdsaK256Module:validate │ 50203 │ │ 4 │
private_kernel_inner │ 107186 │ │ 5 │ SponsoredFPC:sponsor_unconditionally │ 5609 │ │ 6 │
private_kernel_inner │ 107186 │ │ 7 │ Token:transfer_private_to_private │ 72778 │ │ 8 │
private_kernel_inner │ 107186 │ │ 9 │ private_kernel_reset │ 116309 │ │ 10 │ private_kernel_tail │
94439 │ │ 11 │ hiding_kernel │ 41148 │ ├─────┼──────────────────────────────────────┼─────────────┤
│ │ TOTAL │ 864282 │

### entrypoint_with_intent

================================================================================ EXECUTION PROFILE:
[ 'deposit_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐ │ ID │ Method │ Gate Count │
├─────┼──────────────────────────────────────┼─────────────┤ │ 1 │
ObsidionAccount:entrypoint_with_intent │ 114826 │ │ 2 │ private_kernel_init │ 53128 │ │ 3 │
EcdsaK256Module:validate │ 50203 │ │ 4 │ private_kernel_inner │ 107186 │ │ 5 │
SponsoredFPC:sponsor_unconditionally │ 5609 │ │ 6 │ private_kernel_inner │ 107186 │ │ 7 │
Deposit:deposit_private │ 5945 │ │ 8 │ private_kernel_inner │ 107186 │ │ 9 │
Token:transfer_private_to_private │ 72778 │ │ 10 │ private_kernel_inner │ 107186 │ │ 11 │
ObsidionAccount:verify_private_authwit │ 6420 │ │ 12 │ private_kernel_inner │ 107186 │ │ 13 │
private_kernel_reset │ 125079 │ │ 14 │ private_kernel_tail │ 94439 │ │ 15 │ hiding_kernel │ 41148 │
├─────┼──────────────────────────────────────┼─────────────┤ │ │ TOTAL │ 1105505 │
└─────┴──────────────────────────────────────┴─────────────┘
================================================================================
