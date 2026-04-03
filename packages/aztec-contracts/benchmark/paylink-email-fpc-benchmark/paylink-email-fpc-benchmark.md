# Flow Benchmark Results

Generated: 2026-03-19 12:52:32

## Summary

| Flow | Function | Total Gates | Kernel Inner # | Largest Circuit | Circuit Gates | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |
|------|----------|-------------|----------------|-----------------|---------------|--------|------------|-------------|--------------|---------------|
| paylink-email-benchmark-fpc | deposit (google) | 828495 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email-benchmark-fpc | claim (google) | 1003302 | 3 | PaylinkEmail:claim | 254642 | 8540857800000 | 6 | 1 | 3 | 1 |
| paylink-email-benchmark-fpc | deposit (refund_pre_claim) | 828495 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email-benchmark-fpc | refund_pre_claim | 755787 | 3 | private_kernel_reset | 122505 | 7896748200000 | 6 | 1 | 3 | 1 |
| paylink-email-benchmark-teardown-fpc | deposit (google) | 874684 | 4 | private_kernel_reset | 122505 | 17051595000000 | 8 | 3 | 4 | 1 |
| paylink-email-benchmark-teardown-fpc | claim (google) | 1003302 | 3 | PaylinkEmail:claim | 254642 | 16879357800000 | 6 | 1 | 3 | 1 |
| paylink-email-benchmark-teardown-fpc | deposit (refund_pre_claim) | 874684 | 4 | private_kernel_reset | 122505 | 17051595000000 | 8 | 3 | 4 | 1 |
| paylink-email-benchmark-teardown-fpc | refund_pre_claim | 755787 | 3 | private_kernel_reset | 122505 | 16235248200000 | 6 | 1 | 3 | 1 |
| paylink-email-sponsor-zk-fpc | deposit (google) | 886299 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email-sponsor-zk-fpc | claim (google) | 1003302 | 3 | PaylinkEmail:claim | 254642 | 8540857800000 | 6 | 1 | 3 | 1 |
| paylink-email-sponsor-zk-fpc | deposit (refund_pre_claim) | 886299 | 4 | private_kernel_reset | 122505 | 6177120000000 | 8 | 3 | 4 | 1 |
| paylink-email-sponsor-zk-fpc | refund_pre_claim | 755787 | 3 | private_kernel_reset | 122505 | 7896748200000 | 6 | 1 | 3 | 1 |

## Gate Count Details

### paylink-email-benchmark-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark | 5713 |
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
| | **TOTAL** | **828495** |

### paylink-email-benchmark-fpc: claim (google)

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

### paylink-email-benchmark-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark | 5713 |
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
| | **TOTAL** | **828495** |

### paylink-email-benchmark-fpc: refund_pre_claim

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

### paylink-email-benchmark-teardown-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark_teardown | 5788 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 88998 |
| 13 | hiding_kernel | 38069 |
| | **TOTAL** | **874684** |

### paylink-email-benchmark-teardown-fpc: claim (google)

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

### paylink-email-benchmark-teardown-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark_teardown | 5788 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 10172 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 88713 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 14328 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 88998 |
| 13 | hiding_kernel | 38069 |
| | **TOTAL** | **874684** |

### paylink-email-benchmark-teardown-fpc: refund_pre_claim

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

### paylink-email-sponsor-zk-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_sponsor_zk | 63517 |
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
| | **TOTAL** | **886299** |

### paylink-email-sponsor-zk-fpc: claim (google)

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

### paylink-email-sponsor-zk-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 54352 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_sponsor_zk | 63517 |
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
| | **TOTAL** | **886299** |

### paylink-email-sponsor-zk-fpc: refund_pre_claim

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

