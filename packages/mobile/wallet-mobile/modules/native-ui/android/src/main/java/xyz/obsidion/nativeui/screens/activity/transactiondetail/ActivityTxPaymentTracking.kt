package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxPaymentTracking.swift —
 * the "Payment tracking" step timeline (gradient connector for done/active
 * steps, dotted connector for upcoming ones).
 */
@Composable
fun ActivityTxPaymentTracking(
    steps: List<ActivityTxStep>,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier,
    ) {
        BasicText(
            text = "Payment tracking",
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
        )

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Color.White.copy(alpha = 0.15f))
                .padding(vertical = 16.dp, horizontal = 12.dp),
        ) {
            steps.forEachIndexed { index, step ->
                ActivityTxPaymentTrackingStep(
                    step = step,
                    isFirst = index == 0,
                    isLast = index == steps.size - 1,
                )
            }
        }
    }
}

@Composable
fun ActivityTxPaymentTrackingStep(
    step: ActivityTxStep,
    isFirst: Boolean,
    isLast: Boolean,
    modifier: Modifier = Modifier,
) {
    // IntrinsicSize.Min lets the connector fill the row's natural height
    // without expanding it (the SwiftUI HStack sizing behavior); the min-40dp
    // frame from iOS lives on the content row so it feeds the intrinsic pass.
    Row(
        horizontalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min),
    ) {
        StepConnector(
            status = step.status,
            modifier = Modifier
                .width(2.dp)
                .fillMaxHeight()
                .padding(vertical = 6.dp),
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 40.dp)
                .padding(vertical = 10.dp),
        ) {
            BasicText(
                text = step.label,
                style = AppTypography.appCaptionMedium.copy(
                    color = when (step.status) {
                        ActivityTxStepStatus.Done, ActivityTxStepStatus.Active -> Color.White
                        ActivityTxStepStatus.Upcoming -> AppTheme.secondaryText
                    },
                ),
            )
            Spacer(modifier = Modifier.weight(1f))
            val trailing = step.trailing
            if (trailing != null) {
                BasicText(
                    text = trailing,
                    style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                )
            } else {
                StepStatusIcon(step.status)
            }
        }
    }
}

@Composable
private fun StepConnector(status: ActivityTxStepStatus, modifier: Modifier = Modifier) {
    when (status) {
        ActivityTxStepStatus.Done, ActivityTxStepStatus.Active -> Box(
            modifier = modifier
                .clip(CircleShape)
                .background(
                    Brush.verticalGradient(
                        colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
                    ),
                ),
        )

        ActivityTxStepStatus.Upcoming -> Canvas(modifier = modifier) {
            val x = size.width / 2f
            drawLine(
                color = AppTheme.secondaryText.copy(alpha = 0.35f),
                start = Offset(x, 0f),
                end = Offset(x, size.height),
                strokeWidth = 2.dp.toPx(),
                cap = StrokeCap.Round,
                pathEffect = PathEffect.dashPathEffect(
                    floatArrayOf(2.dp.toPx(), 3.dp.toPx()),
                ),
            )
        }
    }
}

@Composable
private fun StepStatusIcon(status: ActivityTxStepStatus) {
    when (status) {
        // iOS uses SF "checkmark" at .appMicro in accent green.
        ActivityTxStepStatus.Done -> BasicText(
            text = "✓",
            style = AppTypography.appMicro.copy(color = AppTheme.accentGreen),
        )

        // iOS shows a rotating "arrow.trianglehead.2.clockwise.rotate.90"
        // glyph; the shared open-arc spinner is the Android equivalent.
        ActivityTxStepStatus.Active -> RotatingSpinnerIcon(size = 12.dp)

        ActivityTxStepStatus.Upcoming -> Canvas(modifier = Modifier.size(11.dp)) {
            drawCircle(
                color = AppTheme.secondaryText.copy(alpha = 0.5f),
                radius = (size.minDimension - 1.5.dp.toPx()) / 2f,
                style = Stroke(width = 1.5.dp.toPx()),
            )
        }
    }
}
