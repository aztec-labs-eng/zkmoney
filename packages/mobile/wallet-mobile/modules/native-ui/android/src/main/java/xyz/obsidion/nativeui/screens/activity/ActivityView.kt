package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.ActivityListRow
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.DateGrouping
import xyz.obsidion.nativeui.components.HomeTransaction
import xyz.obsidion.nativeui.components.HomeTransactionKind
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Activity/ActivityView.swift — the Activity tab:
 * aurora background, a pinned header (top nav + search + filter pills), and a
 * date-grouped transaction list. Filtering / search logic mirrors the SwiftUI
 * computed properties 1:1.
 */
@Composable
fun ActivityView(
    transactions: List<HomeTransaction>,
    recovery: ActivityRecoveryItem? = null,
    activeFilter: ActivityFilter?,
    onActiveFilterChange: (ActivityFilter?) -> Unit,
    onBack: () -> Unit = {},
    onFilterTap: () -> Unit = {},
    onTransactionTap: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    var searchText by remember { mutableStateOf("") }
    val focusManager = LocalFocusManager.current

    val filteredTransactions = transactions
        .filter { matchesFilter(it, activeFilter) && matchesSearch(it, searchText) }
        .sortedByDescending { it.timestamp }

    val sections = DateGrouping.group(filteredTransactions) { it.timestamp }
    val hasResults = filteredTransactions.isNotEmpty()

    Box(
        modifier = modifier
            .fillMaxSize()
            // Tap outside any interactive element dismisses the search
            // keyboard — the Compose analogue of resigning the first responder.
            .pointerInput(Unit) {
                detectTapGestures(onTap = { focusManager.clearFocus() })
            },
    ) {
        AuroraBackground()

        if (hasResults) {
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(24.dp),
                contentPadding = PaddingValues(
                    start = 24.dp,
                    end = 24.dp,
                    top = ActivityPinnedHeaderDefaults.height,
                    bottom = 140.dp,
                ),
                modifier = Modifier.fillMaxSize(),
            ) {
                if (recovery != null) {
                    item(key = "recovery") {
                        ActivityRecoveryCard(
                            counterparty = recovery.counterparty,
                            timestamp = recovery.timestamp,
                            amount = recovery.amount,
                            avatar = recovery.avatar,
                            kind = recovery.kind,
                            message = recovery.message,
                            ctaTitle = recovery.ctaTitle,
                            onRecover = recovery.onRecover,
                        )
                    }
                }

                sections.forEach { section ->
                    item(key = "section-${section.id}") {
                        DateGroupSection(section.dateLabel, section.items, onTransactionTap)
                    }
                }
            }
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        top = ActivityPinnedHeaderDefaults.height + 80.dp,
                        bottom = 140.dp,
                    ),
            ) {
                EmptyState(activeFilter, searchText)
            }
        }

        ActivityPinnedHeader(
            searchText = searchText,
            onSearchTextChange = { searchText = it },
            activeFilter = activeFilter,
            onActiveFilterChange = onActiveFilterChange,
            onBack = onBack,
            onFilter = onFilterTap,
            modifier = Modifier.align(Alignment.TopCenter),
        )
    }
}

private fun matchesFilter(tx: HomeTransaction, filter: ActivityFilter?): Boolean {
    if (filter == null) return true
    return when (filter) {
        // Unsettled / actionable: in-flight rows, an awaiting-claim paylink
        // (phaseLabel "Pending"), or a money request.
        ActivityFilter.Pending ->
            tx.pending || tx.phaseLabel == "Pending" || tx.kind == HomeTransactionKind.IncomingRequest
        // Deposits are incoming, withdrawals outgoing — they fold into the
        // Received / Sent facets (the dedicated bridge filters were dropped
        // to match the 3-chip Figma).
        ActivityFilter.Received ->
            tx.kind == HomeTransactionKind.Received || tx.kind == HomeTransactionKind.Deposit
        ActivityFilter.Sent ->
            tx.kind == HomeTransactionKind.Sent || tx.kind == HomeTransactionKind.Withdraw
    }
}

private fun matchesSearch(tx: HomeTransaction, searchText: String): Boolean {
    if (searchText.isEmpty()) return true
    return tx.counterparty.lowercase().contains(searchText.lowercase())
}

@Composable
private fun DateGroupSection(
    dateLabel: String,
    items: List<HomeTransaction>,
    onTransactionTap: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(
            text = dateLabel,
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
        )

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items.forEach { tx ->
                ActivityListRow(
                    transaction = tx,
                    modifier = Modifier
                        .scaleClickable { onTransactionTap(tx.id) }
                        .testTag("activity-transaction-${tx.id}"),
                )
            }
        }
    }
}

@Composable
private fun EmptyState(activeFilter: ActivityFilter?, searchText: String) {
    val copy = when {
        activeFilter != null -> "No ${activeFilter.displayLabel.lowercase()} transactions"
        searchText.isNotEmpty() -> "No transactions match \"$searchText\""
        else -> "No transactions yet"
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.testTag("activity-empty-state"),
    ) {
        IconShape(
            path = IconShapes::clockIconShapePath,
            tint = Color.White.copy(alpha = 0.2f),
            evenOdd = true,
            modifier = Modifier.size(40.dp),
        )

        BasicText(
            text = copy,
            style = AppTypography.appCardTitleMedium.copy(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color.White, colorFromHex("#DEDEDE")),
                ),
            ),
        )
    }
}
