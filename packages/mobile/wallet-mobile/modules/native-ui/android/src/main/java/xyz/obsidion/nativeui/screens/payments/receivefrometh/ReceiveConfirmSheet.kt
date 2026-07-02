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
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveConfirmSheet.swift.
 *
 * "Confirm details" sheet for the Receive-from-an-Ethereum-address flow (Figma
 * node 7585-11142). Presented over the amount screen via FloatingSheet when
 * the user taps "Send money".
 *
 * "Confirm & Send" hands off to the connected external wallet immediately —
 * there is no 5-second undo window, because an L1 transfer signed in the
 * wallet broadcasts at once and can't be aborted (product decision, 2026-06-18).
 *
 * Content only — the host presents it via FloatingSheet, which draws the
 * sheet-surface card + scrim + swipe-to-dismiss. Hugs its height; draws its
 * own floating drag handle.
 */
@Composable
fun ReceiveConfirmSheet(
    fromAddress: String,
    amountText: String,
    currency: String,
    networkName: String,
    onBack: () -> Unit = {},
    onConfirm: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        Column(
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
        ) {
            Header(onBack)

            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (fromAddress.isNotEmpty()) {
                    ReceiveFromCard(fromAddress)
                }
                DetailsCard(amountText)
                TokenNetworkCard(currency, networkName)
            }

            PrimaryGradientButton(title = "Confirm & Send", onClick = onConfirm)
        }

        SheetDragHandle(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 8.dp),
        )
    }
}

@Composable
private fun Header(onBack: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(40.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = "Confirm details",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 24.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = 0.3.sp,
                brush = AppTheme.titleTextGradient,
            ),
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            GlassCircleButton(onClick = onBack) {
                IconShape(
                    path = IconShapes::backArrowShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
        }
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
private fun DetailsCard(amountText: String) {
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
        LabelValueRow("Date", dateText())
        LabelValueRow("Fees", "Free")
        LabelValueRow("Estimated time", "~15 minutes")
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )
        LabelValueRow("Amount", amountText, emphasized = true)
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
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = "Token",
                style = TextStyle(fontFamily = AppFonts.sen, fontSize = 14.sp, color = AppTheme.secondaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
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
                BasicText(
                    text = currency,
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AppTheme.primaryText,
                    ),
                )
            }
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = "Network",
                style = TextStyle(fontFamily = AppFonts.sen, fontSize = 14.sp, color = AppTheme.secondaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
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
                BasicText(
                    text = networkName,
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AppTheme.primaryText,
                    ),
                )
            }
        }
    }
}

@Composable
private fun LabelValueRow(label: String, value: String, emphasized: Boolean = false) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = if (emphasized) 16.sp else 14.sp,
                color = AppTheme.secondaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = if (emphasized) 16.sp else 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.primaryText,
            ),
        )
    }
}

private fun dateText(): String {
    val formatter = SimpleDateFormat("HH:mm", Locale.getDefault())
    return "Today, ${formatter.format(Date())}"
}
