---
category: Payments
---
An amount under a two-way switch: `mineLabel` ("You see") shows it plainly, `publicLabel` ("The blockchain sees") blurs it. Pass the amount without its cents as `amount` and the cents as `cents`, which sets them smaller, as on the split's fully paid page.

Until someone clicks a view, the card flips between the two every 4.2 seconds, paced by a CSS animation rather than a timer. A click holds the picked view for good. Readers who ask for reduced motion get the owner's view and no flipping. The behavior follows the marketing site's hero card, which flips the same way. All words come in as props.
