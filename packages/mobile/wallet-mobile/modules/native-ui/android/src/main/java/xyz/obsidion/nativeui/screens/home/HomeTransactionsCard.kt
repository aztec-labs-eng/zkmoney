package xyz.obsidion.nativeui.screens.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.ActivityListRow
import xyz.obsidion.nativeui.components.HomeTransaction
import xyz.obsidion.nativeui.components.verticalAlphaMask
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Home/HomeTransactionsCard.swift — the
 * Transactions / Pending tabbed card on Home.
 */
@Composable
fun HomeTransactionsCard(
    tabs: List<String>,
    activeTab: Int,
    onActiveTabChange: (Int) -> Unit,
    transactions: List<HomeTransaction> = emptyList(),
    pendingTransactions: List<HomeTransaction> = emptyList(),
    showDepositOverlay: Boolean = true,
    emptyTitle: String,
    emptyDescription: String,
    ctaTitle: String,
    onCTATap: () -> Unit,
    onSeeAllTap: (() -> Unit)? = null,
    onTransactionTap: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val pendingCount = pendingTransactions.size
    val isPendingTabActive =
        activeTab in tabs.indices && tabs[activeTab].lowercase() == "pending"

    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.03f))
            .padding(16.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                tabs.forEachIndexed { index, title ->
                    TabLabel(
                        text = title,
                        isActive = activeTab == index,
                        pendingCount = pendingCount,
                        onTap = { onActiveTabChange(index) },
                    )
                }
            }
            Spacer(modifier = Modifier.weight(1f))
            if (!showDepositOverlay) {
                Box(modifier = Modifier.scaleClickable(onClick = { onSeeAllTap?.invoke() })) {
                    IconShape(
                        path = IconShapes::arrowRightShapePath,
                        tint = AppTheme.primaryText,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }

        if (showDepositOverlay) {
            Box {
                Box(
                    modifier = Modifier.verticalAlphaMask(
                        0f to 1f,
                        0.4f to 1f,
                        1f to 0f,
                    ),
                ) {
                    BackgroundContent(transactions)
                }
                DepositOverlay(
                    emptyTitle = emptyTitle,
                    emptyDescription = emptyDescription,
                    ctaTitle = ctaTitle,
                    onCTATap = onCTATap,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (isPendingTabActive) {
                    if (pendingTransactions.isEmpty()) {
                        EmptyStateLine("No pending transactions")
                    } else {
                        pendingTransactions.forEach { tx -> TransactionRow(tx, onTransactionTap) }
                    }
                } else {
                    if (transactions.isEmpty()) {
                        // Funded users with no settled history yet would otherwise
                        // see a blank tab — mirror the pending empty state so it
                        // reads intentionally empty rather than broken.
                        EmptyStateLine("No transactions yet")
                    } else {
                        transactions.forEach { tx -> TransactionRow(tx, onTransactionTap) }
                    }
                }
            }
        }
    }
}

@Composable
private fun TransactionRow(tx: HomeTransaction, onTransactionTap: (String) -> Unit) {
    Box(modifier = Modifier.scaleClickable(onClick = { onTransactionTap(tx.id) })) {
        ActivityListRow(transaction = tx)
    }
}

@Composable
private fun EmptyStateLine(text: String) {
    BasicText(
        text = text,
        style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
    )
}

@Composable
private fun TabLabel(
    text: String,
    isActive: Boolean,
    pendingCount: Int,
    onTap: () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.scaleClickable(onClick = onTap),
    ) {
        // iOS uses `.system(size: 16)` here (not Sen) — default platform font.
        BasicText(
            text = text,
            style = TextStyle(
                fontSize = 16.sp,
                fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
                color = if (isActive) AppTheme.primaryText else AppTheme.secondaryText,
            ),
        )

        if (text.lowercase() == "pending" && pendingCount > 0) {
            Box(
                modifier = Modifier
                    .defaultMinSize(minWidth = 20.dp, minHeight = 20.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = "$pendingCount",
                    style = AppTypography.appCaptionMedium.copy(
                        color = Color.White,
                        textAlign = TextAlign.Center,
                    ),
                )
            }
        }
    }
}

@Composable
private fun BackgroundContent(transactions: List<HomeTransaction>) {
    if (transactions.isEmpty()) {
        SkeletonRow()
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            transactions.forEach { tx -> ActivityListRow(transaction = tx) }
        }
    }
}

@Composable
private fun DepositOverlay(
    emptyTitle: String,
    emptyDescription: String,
    ctaTitle: String,
    onCTATap: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 40.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // TODO(asset: home-empty-deposit) — imageset is SVG-only, no PNG to
            // copy. Placeholder keeps the 64x47 layout slot until a vector
            // drawable lands.
            Box(
                modifier = Modifier
                    .size(width = 64.dp, height = 47.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color.White.copy(alpha = 0.08f)),
            )

            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                BasicText(
                    text = emptyTitle,
                    style = TextStyle(fontSize = 16.sp, color = AppTheme.primaryText),
                )
                BasicText(
                    text = emptyDescription,
                    style = AppTypography.appCaption.copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                    modifier = Modifier.widthIn(max = 211.dp),
                )
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = onCTATap),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                text = ctaTitle,
                style = AppTypography.appSectionHead.copy(color = Color.White),
            )
        }
    }
}

@Composable
private fun SkeletonRow() {
    val shape = RoundedCornerShape(12.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f)),
        )
        Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Box(
                modifier = Modifier
                    .size(width = 101.dp, height = 13.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.1f)),
            )
            Box(
                modifier = Modifier
                    .size(width = 82.dp, height = 13.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.1f)),
            )
        }
    }
}
