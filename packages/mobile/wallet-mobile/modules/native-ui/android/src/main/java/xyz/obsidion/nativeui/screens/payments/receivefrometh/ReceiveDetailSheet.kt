package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveDetailSheet.swift.
 *
 * Received-transfer detail sheet for the Receive-from-an-Ethereum-address
 * flow (Figma nodes 7585-11350 in-progress / 7585-11455 completed). Shown
 * after the user confirms and the external wallet broadcasts the transfer;
 * the deposit lifecycle (`DepositRecord.phase`) drives the status.
 *
 * Per the skip-5s decision there is no "Cancel transaction" button — an L1
 * transfer can't be aborted once signed; the in-progress state is
 * informational (a gold spinner + remaining-time), resolving to a green
 * "Completed".
 *
 * Content only — the host ([ReceiveDetailContentView]) draws the scrim + card.
 */
@Composable
fun ReceiveDetailSheet(
    status: String,
    statusRemaining: String,
    amount: String,
    fromAddress: String,
    dateText: String,
    estimatedTime: String,
    currency: String,
    networkName: String,
    onClose: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        Column(
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth()) {
                GlassCircleButton(onClick = onClose) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                LiquidGlassPill(
                    label = "Received",
                    icon = "",
                    customIcon = {
                        // Mirrored share-forward arrow (iOS scaleEffect(x: -1)).
                        IconShape(
                            path = { size ->
                                val p = IconShapes.shareForwardFillIconShapePath(size)
                                val m = androidx.compose.ui.graphics.Matrix()
                                m.scale(-1f, 1f, 1f)
                                m.translate(-size.width, 0f, 0f)
                                p.transform(m)
                                p
                            },
                            tint = Color.White,
                            modifier = Modifier.size(12.dp),
                        )
                    },
                )
                BasicText(
                    text = amount,
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 50.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AppTheme.primaryText,
                    ),
                    maxLines = 1,
                )
            }

            if (fromAddress.isNotEmpty()) {
                ReceiveFromCard(fromAddress)
            }
            DetailsCard(
                status = status,
                statusRemaining = statusRemaining,
                dateText = dateText,
                estimatedTime = estimatedTime,
            )
            TokenNetworkCard(currency = currency, networkName = networkName)
        }

        SheetDragHandle(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 8.dp),
        )
    }
}

@Composable
private fun ReceiveFromCard(fromAddress: String) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.5.dp, AppTheme.purpleCyanGradient, shape)
            .padding(24.dp),
    ) {
        BasicText(
            text = "Receive from",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = AppTheme.primaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = fromAddress,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.primaryText,
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun DetailsCard(
    status: String,
    statusRemaining: String,
    dateText: String,
    estimatedTime: String,
) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(24.dp),
    ) {
        DetailLabelRow(label = "Date") {
            BasicText(text = dateText, style = senSemibold(AppTheme.primaryText))
        }
        DetailLabelRow(label = "Fees") {
            BasicText(text = "Free", style = senSemibold(AppTheme.primaryText))
        }
        DetailLabelRow(label = "Estimated time") {
            BasicText(text = estimatedTime, style = senSemibold(AppTheme.primaryText))
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )
        DetailLabelRow(label = "Status") {
            StatusTrailing(status = status, statusRemaining = statusRemaining)
        }
    }
}

@Composable
private fun StatusTrailing(status: String, statusRemaining: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        when (status) {
            "completed" -> {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(AppTheme.accentGreen),
                )
                BasicText(text = "Completed", style = senSemibold(AppTheme.accentGreen))
            }
            "failed" -> {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(AppTheme.accentPink),
                )
                BasicText(text = "Failed", style = senSemibold(AppTheme.accentPink))
            }
            else -> {
                RotatingSpinnerIcon(size = 8.dp, color = AppTheme.accentGold)
                BasicText(text = statusRemaining, style = senSemibold(AppTheme.accentGold))
            }
        }
    }
}

@Composable
private fun TokenNetworkCard(currency: String, networkName: String) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(24.dp),
    ) {
        DetailLabelRow(label = "Token") {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    painter = painterResource(R.drawable.usdc_logo),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(16.dp),
                )
                BasicText(text = currency, style = senSemibold(AppTheme.primaryText))
            }
        }
        DetailLabelRow(label = "Network") {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    painter = painterResource(R.drawable.eth_network_icon),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(16.dp).clip(CircleShape),
                )
                BasicText(text = networkName, style = senSemibold(AppTheme.primaryText))
            }
        }
    }
}

@Composable
private fun DetailLabelRow(label: String, trailing: @Composable () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                color = AppTheme.secondaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        trailing()
    }
}

private fun senSemibold(color: Color) = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 14.sp,
    fontWeight = FontWeight.SemiBold,
    color = color,
)
