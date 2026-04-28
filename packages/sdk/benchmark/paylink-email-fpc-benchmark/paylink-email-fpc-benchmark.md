# Flow Benchmark Results

Generated: 2026-04-28 09:47:30

## Summary

| Flow | Function | Total Gates | Kernel Inner # | Largest Circuit | Circuit Gates | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |
|------|----------|-------------|----------------|-----------------|---------------|--------|------------|-------------|--------------|---------------|
| paylink-email-benchmark-fpc | deposit (google) | 934147 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-email-benchmark-fpc | claim (google) | 892477 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 7443490800000 | 3 | 1 | 1 | 1 |
| paylink-email-benchmark-fpc | deposit (refund_pre_claim) | 934147 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-email-benchmark-fpc | refund_pre_claim | 851794 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 6903268200000 | 3 | 1 | 1 | 1 |
| paylink-email-benchmark-teardown-fpc | deposit (google) | 980336 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 16058115000000 | 5 | 3 | 2 | 1 |
| paylink-email-benchmark-teardown-fpc | claim (google) | 892477 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 15781990800000 | 3 | 1 | 1 | 1 |
| paylink-email-benchmark-teardown-fpc | deposit (refund_pre_claim) | 980336 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 16058115000000 | 5 | 3 | 2 | 1 |
| paylink-email-benchmark-teardown-fpc | refund_pre_claim | 851794 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 15241768200000 | 3 | 1 | 1 | 1 |
| paylink-email-sponsor-zk-fpc | deposit (google) | 991809 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-email-sponsor-zk-fpc | claim (google) | 892477 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 7443490800000 | 3 | 1 | 1 | 1 |
| paylink-email-sponsor-zk-fpc | deposit (refund_pre_claim) | 991809 | 4 | ObsidionToken:transfer_private_to_private | 194907 | 5636520000000 | 5 | 3 | 2 | 1 |
| paylink-email-sponsor-zk-fpc | refund_pre_claim | 851794 | 3 | ObsidionToken:transfer_private_to_private | 194907 | 6903268200000 | 3 | 1 | 1 | 1 |

## Gate Count Details

### paylink-email-benchmark-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark | 7133 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **934147** |

### paylink-email-benchmark-fpc: claim (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:claim | 49239 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **892477** |

### paylink-email-benchmark-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark | 7133 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **934147** |

### paylink-email-benchmark-fpc: refund_pre_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:refund_pre_claim | 8556 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851794** |

### paylink-email-benchmark-teardown-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark_teardown | 7208 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 88998 |
| 13 | hiding_kernel | 38069 |
| | **TOTAL** | **980336** |

### paylink-email-benchmark-teardown-fpc: claim (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:claim | 49239 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **892477** |

### paylink-email-benchmark-teardown-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_benchmark_teardown | 7208 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 88998 |
| 13 | hiding_kernel | 38069 |
| | **TOTAL** | **980336** |

### paylink-email-benchmark-teardown-fpc: refund_pre_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:refund_pre_claim | 8556 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851794** |

### paylink-email-sponsor-zk-fpc: deposit (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_sponsor_zk | 64795 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **991809** |

### paylink-email-sponsor-zk-fpc: claim (google)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:claim | 49239 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **892477** |

### paylink-email-sponsor-zk-fpc: deposit (refund_pre_claim)

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | ObsidionFPC:fee_entrypoint_sponsor_zk | 64795 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:deposit | 11607 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | SchnorrAccount:verify_private_authwit | 12577 |
| 10 | private_kernel_inner | 101237 |
| 11 | private_kernel_reset | 122505 |
| 12 | private_kernel_tail | 44565 |
| 13 | hiding_kernel | 36388 |
| | **TOTAL** | **991809** |

### paylink-email-sponsor-zk-fpc: refund_pre_claim

| ID | Method | Gate Count |
|----|--------|-----------|
| 1 | SchnorrAccount:entrypoint | 52706 |
| 2 | private_kernel_init | 46811 |
| 3 | SponsoredFPC:sponsor_unconditionally | 5501 |
| 4 | private_kernel_inner | 101237 |
| 5 | PaylinkEmail:refund_pre_claim | 8556 |
| 6 | private_kernel_inner | 101237 |
| 7 | ObsidionToken:transfer_private_to_private | 194907 |
| 8 | private_kernel_inner | 101237 |
| 9 | private_kernel_reset | 112535 |
| 10 | private_kernel_tail | 88998 |
| 11 | hiding_kernel | 38069 |
| | **TOTAL** | **851794** |

