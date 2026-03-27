# Flow Benchmark Results

Generated: 2026-03-19 12:20:16

## Summary

| Flow | Function | Total Gates | Kernel Inner # | Largest Circuit | Circuit Gates | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |
|------|----------|-------------|----------------|-----------------|---------------|--------|------------|-------------|--------------|---------------|
| paylink-email | deposit (google) | 828283 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email | claim (google) | 1003302 | 3 | PaylinkEmail:claim | 254642 | 8540857800000 | 6 | 1 | 3 | 1 |
| paylink-email | deposit (apple) | 828283 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email | claim (apple) | 1003302 | 3 | PaylinkEmail:claim | 254642 | 8540857800000 | 6 | 1 | 3 | 1 |
| paylink-email | deposit (refund_pre_claim) | 828283 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email | refund_pre_claim | 755787 | 3 | private_kernel_reset | 122505 | 7896748200000 | 6 | 1 | 3 | 1 |
| paylink-email | deposit (refund_post_claim) | 828283 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email | refund_post_claim | 755787 | 3 | private_kernel_reset | 122505 | 7898890200000 | 6 | 1 | 3 | 1 |

## Gate Count Details

### paylink-email: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **828283** |

### paylink-email: claim (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:claim | 254642 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 122505 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **1003302** |

### paylink-email: deposit (apple)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **828283** |

### paylink-email: claim (apple)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:claim | 254642 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 122505 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **1003302** |

### paylink-email: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **828283** |

### paylink-email: refund_pre_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:refund_pre_claim | 7127 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 122505 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **755787** |

### paylink-email: deposit (refund_post_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **828283** |

### paylink-email: refund_post_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:refund_post_claim | 7127 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 122505 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **755787** |

