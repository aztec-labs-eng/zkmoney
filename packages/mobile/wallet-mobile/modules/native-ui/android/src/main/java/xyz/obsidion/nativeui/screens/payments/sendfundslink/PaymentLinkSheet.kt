package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.ChevronRight
import xyz.obsidion.nativeui.components.ComingSoonPill
import xyz.obsidion.nativeui.components.DimMethodIconChrome
import xyz.obsidion.nativeui.components.ListRow
import xyz.obsidion.nativeui.components.MethodIcon
import xyz.obsidion.nativeui.components.PaymentCard
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/PaymentLinkSheet.swift.
 *
 * Compose state holder mirroring `PaymentLinkSheetViewModel`.
 */
class PaymentLinkSheetViewModel {
    var visible by mutableStateOf(false)
}

/**
 * Bottom-sheet picker shown when the user taps "Payment Link" on the
 * NewPayment page. Two rows: "Send payment" (active) and "Request payment"
 * (disabled). Rendered over the underlying page as a floating sheet
 * (backdrop + slide-up), mirroring `AddContactSheetView`'s overlay pattern.
 */
@Composable
fun PaymentLinkSheet(
    viewModel: PaymentLinkSheetViewModel,
    onDismiss: (() -> Unit)? = null,
    onSendPayment: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    // FloatingSheet supplies the scrim, the slide-up/down spring, and the
    // drag-to-dismiss handling that the iOS view implements by hand.
    xyz.obsidion.nativeui.components.FloatingSheet(
        isPresented = viewModel.visible,
        onDismissRequest = { onDismiss?.invoke() },
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("paylink-intro-sheet"),
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 16.dp, bottom = 16.dp),
            ) {
                SheetDragHandle(opacity = 0.3f)
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(24.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    .padding(top = 4.dp, bottom = 48.dp),
            ) {
                // MARK: title block
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    TitleGradientText(
                        text = "Payment link",
                        style = AppTypography.appDisplay.copy(letterSpacing = 0.3.sp),
                    )
                    BasicText(
                        text = "Generate a link to send or request a specific amount to share with anyone",
                        style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                    )
                }

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    // MARK: send option (active)
                    Box(
                        modifier = Modifier
                            .scaleClickable(onClick = onSendPayment)
                            .testTag("paylink-intro-send"),
                    ) {
                        PaymentCard {
                            ListRow(
                                title = "Send payment",
                                subtitle = "Create a link to send funds to anyone",
                                leading = {
                                    MethodIcon {
                                        // iOS: Image(systemName: "arrow.up.right") — the
                                        // traced send arrow is the closest vector match.
                                        IconShape(
                                            path = IconShapes::sendIconShapePath,
                                            tint = Color.White,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    }
                                },
                                trailing = { ChevronRight() },
                            )
                        }
                    }

                    // MARK: request option (disabled)
                    Box(modifier = Modifier.testTag("paylink-intro-request-disabled")) {
                        PaymentCard {
                            ListRow(
                                title = "Request payment",
                                subtitle = "Create a link to request funds to anyone",
                                disabled = true,
                                floatingTrailing = true,
                                leading = {
                                    // iOS: DimMethodIcon(systemName: "arrow.down.left") —
                                    // the traced receive arrow is the closest vector match.
                                    DimMethodIconChrome {
                                        IconShape(
                                            path = IconShapes::receiveIconShapePath,
                                            tint = Color(0xFF565656),
                                            modifier = Modifier.size(16.dp),
                                        )
                                    }
                                },
                                trailing = { ComingSoonPill() },
                            )
                        }
                    }
                }
            }
        }
    }
}
