# Flow Benchmark Results

Generated: 2026-04-22 09:33:08

## Summary

| Flow | Function | Total Gates | Kernel Inner # | Largest Circuit | Circuit Gates | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |
|------|----------|-------------|----------------|-----------------|---------------|--------|------------|-------------|--------------|---------------|
| paylink-direct | deposit | 932440 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-direct | claim | 851799 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 7137501000000 | 3 | 1 | 1 | 1 |
| paylink-direct | deposit (refund_pre_claim) | 932440 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-direct | refund_pre_claim | 851794 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 6903268200000 | 3 | 1 | 1 | 1 |
| paylink-direct | deposit (refund_post_claim) | 932440 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-direct | refund_post_claim | 851794 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 6905410200000 | 3 | 1 | 1 | 1 |

## Gate Count Details

### paylink-direct: deposit

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:deposit | 11532 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **932440** |

### paylink-direct: claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:claim | 8561 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851799** |

### paylink-direct: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:deposit | 11532 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **932440** |

### paylink-direct: refund_pre_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:refund_pre_claim | 8556 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851794** |

### paylink-direct: deposit (refund_post_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:deposit | 11532 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **932440** |

### paylink-direct: refund_post_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkDirect:refund_post_claim | 8556 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851794** |

