# ---------- L1 observer dashboard ----------

locals {
  l1_observer_dimensions         = "\"deployment.environment.name\", \"service.name\", \"service.version\""
  l1_observer_balance_dimensions = "\"deployment.environment.name\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  l1_observer_label_dimensions   = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"service.name\""
  l1_observer_escrow_dimensions  = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.portal_address\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  l1_observer_funder_dimensions  = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.fee_pool_funder\", \"service.name\""
  l1_observer_state_dimensions   = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.relay_request_state\", \"service.name\""
  l1_observer_jar_dimensions     = "\"deployment.environment.name\", \"oxide.l1_observer.deployment_label\", \"oxide.l1_observer.token_symbol\", \"service.name\""
  l1_observer_filter             = "\"service.name\"=\"oxide-l1-observer\" \"deployment.environment.name\"=\"${var.deployment_env_name}\""

  l1_observer_search = {
    portal_total       = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.portal_escrow_balance\" ${local.l1_observer_filter}', 'Maximum', 300)"
    sipa_deployed      = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.sipa.deployed\" ${local.l1_observer_filter}', 'Maximum', 300)"
    accounts           = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.account.deployed\" ${local.l1_observer_filter}', 'Maximum', 300)"
    frozen_portals     = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.portal.frozen\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fpc_balance        = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.fpc_funder.balance\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fpc_bounty         = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.fpc_funder.bounty\" ${local.l1_observer_filter}', 'Maximum', 300)"
    deposit_count      = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.portal.deposit.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    deposit_volume     = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.portal.deposit.volume\" ${local.l1_observer_filter}', 'Maximum', 300)"
    withdrawal_count   = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.portal.withdrawal.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    withdrawal_volume  = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.portal.withdrawal.volume\" ${local.l1_observer_filter}', 'Maximum', 300)"
    refund_count       = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.portal.refund.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    refund_volume      = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.portal.refund.volume\" ${local.l1_observer_filter}', 'Maximum', 300)"
    tip_count          = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.portal.tip_released.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    tip_volume         = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.portal.tip_released.volume\" ${local.l1_observer_filter}', 'Maximum', 300)"
    registration_count = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.registration.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    registration_fees  = "SEARCH('{Oxide,${local.l1_observer_balance_dimensions}} MetricName=\"oxide.l1_observer.registration.fees\" ${local.l1_observer_filter}', 'Maximum', 300)"
    proven_tip_age     = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.l2.proven_tip_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    proven_tip_overdue = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.l2.proven_tip_overdue\" ${local.l1_observer_filter}', 'Maximum', 300)"
    finalized_tip_age  = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.l2.finalized_tip_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    proven_tip_block   = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.l2.proven_tip_block\" ${local.l1_observer_filter}', 'Maximum', 300)"
    unclaimed          = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.unclaimed\" ${local.l1_observer_filter}', 'Maximum', 300)"
    unclaimed_oldest   = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.unclaimed_oldest_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    claimable          = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.claimable_unclaimed\" ${local.l1_observer_filter}', 'Maximum', 300)"
    claimable_oldest   = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.claimable_unclaimed_oldest_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    unproven           = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.unproven\" ${local.l1_observer_filter}', 'Maximum', 300)"
    unproven_oldest    = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.unproven_oldest_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    unmatched          = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.withdrawal.unmatched\" ${local.l1_observer_filter}', 'Maximum', 300)"
    escrow_unexplained = "SEARCH('{Oxide,${local.l1_observer_escrow_dimensions}} MetricName=\"oxide.l1_observer.portal.escrow_unexplained\" ${local.l1_observer_filter}', 'Minimum', 300)"
    l1_base_fee        = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.l1.base_fee_gwei\" ${local.l1_observer_filter}', 'Maximum', 300)"
    l1_priority_fee    = "SEARCH('{Oxide,${local.l1_observer_dimensions}} MetricName=\"oxide.l1_observer.l1.priority_fee_gwei\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fee_headroom       = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.claim_fpc.fee_headroom\" ${local.l1_observer_filter}', 'Minimum', 300)"
    relay_balance      = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.ledger_balance\" ${local.l1_observer_filter}', 'Minimum', 300)"
    relay_remainder    = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.vault_remainder\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fee_juice          = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.claim_fpc.fee_juice_balance\" ${local.l1_observer_filter}', 'Minimum', 300)"
    fee_pool           = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.fee_pool.balance\" ${local.l1_observer_filter}', 'Minimum', 300)"
    funder_available   = "SEARCH('{Oxide,${local.l1_observer_funder_dimensions}} MetricName=\"oxide.l1_observer.fee_pool.funder_available\" ${local.l1_observer_filter}', 'Minimum', 300)"
    funder_time_left   = "SEARCH('{Oxide,${local.l1_observer_funder_dimensions}} MetricName=\"oxide.l1_observer.fee_pool.funder_time_left\" ${local.l1_observer_filter}', 'Minimum', 300)"
    relay_requests     = "SEARCH('{Oxide,${local.l1_observer_state_dimensions}} MetricName=\"oxide.l1_observer.relay.request.count\" ${local.l1_observer_filter}', 'Maximum', 300)"
    relay_pending      = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.request.pending\" ${local.l1_observer_filter}', 'Maximum', 300)"
    relay_pending_age  = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.request.pending_oldest_age\" ${local.l1_observer_filter}', 'Maximum', 300)"
    relay_expired      = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.request.expired\" ${local.l1_observer_filter}', 'Maximum', 300)"
    relay_locked       = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.request.locked\" ${local.l1_observer_filter}', 'Maximum', 300)"
    relay_cost         = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.relay.cost\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fee_pool_inflow    = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.fee_pool.inflow\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fee_jar_inflow     = "SEARCH('{Oxide,${local.l1_observer_jar_dimensions}} MetricName=\"oxide.l1_observer.fee_jar.inflow\" ${local.l1_observer_filter}', 'Maximum', 300)"
    fee_asset_per_usd  = "SEARCH('{Oxide,${local.l1_observer_label_dimensions}} MetricName=\"oxide.l1_observer.fee_jar.fee_asset_per_usd\" ${local.l1_observer_filter}', 'Maximum', 300)"
  }
}

resource "aws_cloudwatch_dashboard" "l1_observer" {
  dashboard_name = "zkmoney-l1-observer-${var.target}"

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "text"
        x      = 0
        y      = 0
        width  = 24
        height = 7
        properties = {
          markdown = join("\n\n", [
            "## Oxide L1 protocol (${var.deployment_env_name})",
            "**Portal balances** use the ERC-20 symbol read from the token contract. If the contract does not provide a valid symbol, the legend shows its address. **All portals** is the sum over every portal listed in the deployment-env manifest. Balances below 0.000001 token report as zero.",
            "**Deployed SIPAs** are Segregated Incoming Payment Address contracts used for private deposits and registration. The value excludes resolved or funded SIPA addresses that do not have contract code. **Deployed accounts** are Oxide ERC-4337 smart-account contracts.",
            "**FPC funder** shows the current token balance of the FPC funders. The bounty is the amount currently offered to a caller that funds fee juice.",
            "**Observed activity** contains cumulative finalized L1 events since this observer initialized its cursor. It excludes events from before that point.",
            "**L2 tips** show, per manifest label, the age of the proven and finalized L2 tips of its rollup, from their block timestamps. **Overdue** is the part of the proven tip age beyond the proof submission window of the rollup, and it is zero while the rollup proves on time. A user can claim a withdrawal on L1 only after the rollup proves its initiation block.",
            "**Unclaimed withdrawals** are proven L2 withdrawals of a label whose withdrawal id is not spent on its portal after the observer's stuck threshold (2 hours by default). The observer scans the last 20,000 L2 blocks below the proven tip, and up to the checkpointed tip. On a frozen portal it scans only up to the freeze checkpoint. **Claimable** counts the same withdrawals from the L1 proof of their checkpoint. **Unproven** counts withdrawals above the proven tip.",
            "**Relay requests** are the L1 calls that the ClaimFPC of a label asks aztec-relay to run. **Pending** ones have no L1 receipt yet. **Oldest pending** leaves out a request that waits for a proof, such as a withdrawal. **Expired** ones passed their deadline with no receipt and are not refunded yet. **Locked** is the max cost of every request that the vault has not claimed or refunded. The counts by state are cumulative since the observer's first scan. The observer learns a request only while the node still holds its tx, so a request that finalizes during an observer outage is not counted.",
            "**ClaimFPC balances** are what pays for sponsored transactions: the relay balance in the L2 ledger, the remainder that the L1 vault holds until a push returns it, and the fee juice. **FeePool** shows its AZTEC balance, and for the funder of each balance what it can pull now and how long the pool still serves it. **Relay cost against fees in** is cumulative, in AZTEC: what the vault paid for relays, what reached the FeePool, and what reached the fee jar, valued at the jar's current AZTEC price with each jar token counted as 1 USD. The fees reach the FeePool when someone converts the jar, so the two fee lines show the same fees at two stages.",
          ])
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 7
        width  = 16
        height = 6
        properties = {
          title     = "Current portal balances"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.portal_total, id = "total", label = "All portals ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.escrow_unexplained, id = "escrow_unexplained", label = "Unexplained escrow change ($${PROP('Dim.oxide.l1_observer.deployment_label')}, $${PROP('Dim.oxide.l1_observer.portal_address')}, $${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
          ]
          yAxis = { left = { showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 7
        width  = 8
        height = 6
        properties = {
          title     = "Current deployed contracts"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.sipa_deployed, id = "sipas_raw", visible = false }],
            [{ expression = "MAX(sipas_raw)", id = "sipas", label = "SIPA contracts" }],
            [{ expression = local.l1_observer_search.accounts, id = "accounts_raw", visible = false }],
            [{ expression = "MAX(accounts_raw)", id = "accounts", label = "ERC-4337 accounts" }],
            [{ expression = local.l1_observer_search.frozen_portals, id = "frozen_raw", visible = false }],
            [{ expression = "MAX(frozen_raw)", id = "frozen", label = "Frozen portals" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 13
        width  = 12
        height = 6
        properties = {
          title     = "FPC funder"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.fpc_balance, id = "fpc_balance", label = "FPC funder balance ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.fpc_bounty, id = "fpc_bounty", label = "FPC caller bounty ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 13
        width  = 12
        height = 6
        properties = {
          title     = "Observed finalized events"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.deposit_count, id = "deposit_count_raw", visible = false }],
            [{ expression = "MAX(deposit_count_raw)", id = "deposit_count", label = "Deposits" }],
            [{ expression = local.l1_observer_search.withdrawal_count, id = "withdrawal_count_raw", visible = false }],
            [{ expression = "MAX(withdrawal_count_raw)", id = "withdrawal_count", label = "Withdrawals" }],
            [{ expression = local.l1_observer_search.refund_count, id = "refund_count_raw", visible = false }],
            [{ expression = "MAX(refund_count_raw)", id = "refund_count", label = "Refunds" }],
            [{ expression = local.l1_observer_search.tip_count, id = "tip_count_raw", visible = false }],
            [{ expression = "MAX(tip_count_raw)", id = "tip_count", label = "Tip releases" }],
            [{ expression = local.l1_observer_search.registration_count, id = "registration_count_raw", visible = false }],
            [{ expression = "MAX(registration_count_raw)", id = "registration_count", label = "Registrations" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 19
        width  = 12
        height = 6
        properties = {
          title     = "Observed finalized token amounts"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.deposit_volume, id = "deposit_volume", label = "Net deposits ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.withdrawal_volume, id = "withdrawal_volume", label = "Net withdrawals ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.refund_volume, id = "refund_volume", label = "Net refunds ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.tip_volume, id = "tip_volume", label = "Tips released ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.registration_fees, id = "registration_fees", label = "Registration fees ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 19
        width  = 12
        height = 6
        properties = {
          title  = "Portal balance history"
          region = var.region
          period = 300
          view   = "timeSeries"
          metrics = [
            [{ expression = local.l1_observer_search.portal_total, id = "total_history", label = "All portals ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
          ]
          yAxis = { left = { min = 0, label = "Token units", showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 25
        width  = 12
        height = 6
        properties = {
          title  = "FPC funder history"
          region = var.region
          period = 300
          view   = "timeSeries"
          metrics = [
            [{ expression = local.l1_observer_search.fpc_balance, id = "fpc_balance_history", label = "FPC funder ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
            [{ expression = local.l1_observer_search.fpc_bounty, id = "fpc_bounty_history", label = "FPC bounty ($${PROP('Dim.oxide.l1_observer.token_symbol')})" }],
          ]
          yAxis = { left = { min = 0, label = "Token units", showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 25
        width  = 12
        height = 6
        properties = {
          title  = "Deployed contract history"
          region = var.region
          period = 300
          view   = "timeSeries"
          metrics = [
            [{ expression = local.l1_observer_search.sipa_deployed, id = "sipas_history_raw", visible = false }],
            [{ expression = "MAX(sipas_history_raw)", id = "sipas_history", label = "SIPA contracts" }],
            [{ expression = local.l1_observer_search.accounts, id = "accounts_history_raw", visible = false }],
            [{ expression = "MAX(accounts_history_raw)", id = "accounts_history", label = "ERC-4337 accounts" }],
            [{ expression = local.l1_observer_search.frozen_portals, id = "frozen_history_raw", visible = false }],
            [{ expression = "MAX(frozen_history_raw)", id = "frozen_history", label = "Frozen portals" }],
          ]
          yAxis = { left = { min = 0, label = "Deployed contracts", showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 31
        width  = 12
        height = 6
        properties = {
          title     = "L2 tips"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.proven_tip_age, id = "proven_tip_age", label = "Proven tip age, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.proven_tip_overdue, id = "proven_tip_overdue", label = "Proven tip overdue, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.finalized_tip_age, id = "finalized_tip_age", label = "Finalized tip age, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.proven_tip_block, id = "proven_tip_block", label = "Proven tip block ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 31
        width  = 12
        height = 6
        properties = {
          title     = "Unclaimed withdrawals"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.unclaimed, id = "unclaimed", label = "Unclaimed ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.unclaimed_oldest, id = "unclaimed_oldest", label = "Oldest unclaimed, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.claimable, id = "claimable", label = "Claimable unclaimed ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.claimable_oldest, id = "claimable_oldest", label = "Oldest claimable, s since proof ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.unproven, id = "unproven", label = "Unproven ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.unproven_oldest, id = "unproven_oldest", label = "Oldest unproven, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.unmatched, id = "unmatched", label = "Paid with no L2 burn ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 37
        width  = 12
        height = 6
        properties = {
          title     = "Relay requests"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.relay_pending, id = "relay_pending", label = "Pending ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.relay_pending_age, id = "relay_pending_age", label = "Oldest pending, s ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.relay_expired, id = "relay_expired", label = "Expired, not refunded ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.relay_locked, id = "relay_locked", label = "Locked, AZTEC ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 37
        width  = 12
        height = 6
        properties = {
          title  = "Network fees"
          region = var.region
          period = 300
          view   = "timeSeries"
          metrics = [
            [{ expression = local.l1_observer_search.l1_base_fee, id = "l1_base_fee_raw", visible = false }],
            [{ expression = "MAX(l1_base_fee_raw)", id = "l1_base_fee", label = "L1 base fee, gwei" }],
            [{ expression = local.l1_observer_search.l1_priority_fee, id = "l1_priority_fee_raw", visible = false }],
            [{ expression = "MAX(l1_priority_fee_raw)", id = "l1_priority_fee", label = "L1 priority fee, gwei" }],
            [{ expression = local.l1_observer_search.fee_headroom, id = "fee_headroom", label = "ClaimFPC fee headroom ($${PROP('Dim.oxide.l1_observer.deployment_label')})", yAxis = "right" }],
          ]
          yAxis = { left = { min = 0, showUnits = false }, right = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 43
        width  = 12
        height = 6
        properties = {
          title     = "ClaimFPC balances"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.relay_balance, id = "relay_balance", label = "Relay balance, AZTEC ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.relay_remainder, id = "relay_remainder", label = "Remainder in the vault, AZTEC ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.fee_juice, id = "fee_juice", label = "Fee juice, AZTEC ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 43
        width  = 12
        height = 6
        properties = {
          title     = "FeePool"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.fee_pool, id = "fee_pool", label = "FeePool balance, AZTEC ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.funder_available, id = "funder_available", label = "Funder can pull, AZTEC ($${PROP('Dim.oxide.l1_observer.fee_pool_funder')}, $${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.funder_time_left, id = "funder_time_left", label = "Funder served for, s ($${PROP('Dim.oxide.l1_observer.fee_pool_funder')}, $${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 49
        width  = 12
        height = 6
        properties = {
          title     = "Relay requests by state"
          region    = var.region
          period    = 300
          view      = "singleValue"
          sparkline = true
          metrics = [
            [{ expression = local.l1_observer_search.relay_requests, id = "relay_requests", label = "$${PROP('Dim.oxide.l1_observer.relay_request_state')} ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
          ]
          yAxis = { left = { min = 0, showUnits = false } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 49
        width  = 12
        height = 6
        properties = {
          title  = "Relay cost against fees in"
          region = var.region
          period = 300
          view   = "timeSeries"
          metrics = [
            [{ expression = local.l1_observer_search.relay_cost, id = "relay_cost", label = "Relay cost ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.fee_pool_inflow, id = "fee_pool_inflow", label = "Into the FeePool ($${PROP('Dim.oxide.l1_observer.deployment_label')})" }],
            [{ expression = local.l1_observer_search.fee_jar_inflow, id = "fee_jar_inflow_raw", visible = false }],
            [{ expression = local.l1_observer_search.fee_asset_per_usd, id = "fee_asset_per_usd_raw", visible = false }],
            [{ expression = "SUM(fee_jar_inflow_raw) * MAX(fee_asset_per_usd_raw)", id = "fee_jar_inflow", label = "Into the fee jar, at 1 USD per token" }],
          ]
          yAxis = { left = { min = 0, label = "AZTEC", showUnits = false } }
        }
      },
    ]
  })
}
