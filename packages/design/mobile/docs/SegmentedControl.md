---
category: Payments
---
One choice of a few short ones on a single track, such as the amounts of ETH for gas a withdrawal can add. The segments share the track's width equally, and the one picked sits on a pill of the action gradient with a white label. Use `ChoiceCard` when a choice needs a line of its own, and `Chip` for a filter.

A tap picks a segment, and the pill slides to it. A sideways drag, started on any segment, brings the pill under the finger and picks the segment the finger lifts from, with a light haptic each time it crosses onto another. `onChange` hears only of that last one, so what it sets off, such as a new price, runs once a drag. A swipe up or down stays the page's or the sheet's.

From iOS 26 the pill turns into a lens of Liquid Glass while a finger is down, and back into the gradient as it lifts. The labels are drawn over the glass, which blurs what lies under it; the lens of the system's own segmented control bends its labels, and iOS keeps that one to itself. Earlier iOS and Android slide the pill as it is. With Reduce Motion the pill goes from segment to segment at once, with no lens, and with Reduce Transparency it slides without the lens.

The phone's large text grows the labels up to 1.3 times, so they keep to their segments. A screen reader reads each segment as a radio, with whether it is picked, and picks it with a double tap.
