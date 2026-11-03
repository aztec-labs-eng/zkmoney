canvas.width = 1920
canvas.height = 1080

function xBackground(t) {
  ctx.fillStyle = '#070707'
  ctx.fillRect(0, 0, 1920, 1080)
  for (const [x, y, radius, rgb] of [[1710, 150, 1250, '160,0,255'], [190, 1000, 1250, '0,153,255']]) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius)
    g.addColorStop(0, `rgba(${rgb},${0.29 + Math.sin(t * 0.25) * 0.025})`)
    g.addColorStop(1, `rgba(${rgb},0)`)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 1920, 1080)
  }
}
function xChrome(t, note) {
  text('zk.money', 96, 91, 40, WHITE, 700)
  pill('BUILT ON AZTEC', 1605, 58, 218)
  text(note, 96, 1010, 24, MUTED)
  box(96, 1045, 1728, 2, 1, '#ffffff14')
  box(96, 1045, 1728 * clamp(t / 34), 2, 1, gradient(96, 1045, 1728))
}
function xHeadline(rows, y, size, t, start) {
  rows.forEach((row, i) => reveal((t - start - i * 0.1) / 0.6, () => {
    text(row, 96, y + i * size * 1.06, size, WHITE, 700)
  }))
}
function xBook(t, close = 0, scale = 1.06) {
  ctx.save()
  ctx.translate(850, -265)
  diary(t, close, scale, 846)
  ctx.restore()
}
scenes[0].draw = t => {
  const displayTime = Math.max(0.8, t)
  xHeadline(['Your Ethereum', 'payments are a'], 338, 85, displayTime, 0)
  reveal((displayTime - 0.2) / 0.6, () => text('public diary.', 96, 544, 113, gradient(96, 0, 870), 700))
  pill('OPEN FOR ANYONE TO READ', 96, 640, 460, true)
  xBook(t)
}
scenes[1].draw = t => {
  xHeadline(['The details', 'are the diary.'], 394, 91, t, 3.5)
  const entries = [['Your balance', '$12,480.00'], ['What you spent', '$86.00'], ['Who you paid', '0xA1…9F2B']]
  entries.forEach(([label, value], i) => reveal((t - 3.65 - i * 1.15) / 0.5, () => {
    const y = 234 + i * 222
    box(920, y, 904, 186, 26, '#181818ee', '#ffffff28')
    box(920, y + 23, 5, 140, 2, gradient(0, y, 0, 186))
    text(label, 956, y + 49, 30, MUTED)
    text(value, 956, y + 135, 59, WHITE, 600)
    pill('PUBLIC', 1638, y + 100, 146, true)
  }))
}
scenes[2].draw = t => {
  xHeadline(['Anyone can', 'read it.'], 378, 97, t, 8.5)
  reveal((t - 8.65) / 0.6, () => text('The history stays.', 96, 625, 65, gradient(96, 0, 840), 700))
  for (let i = 3; i >= 1; i--) {
    ctx.save()
    ctx.globalAlpha *= 0.16 + (3 - i) * 0.05
    ctx.translate(i * 12, -i * 22)
    xBook(t, 0, 1.02)
    ctx.restore()
  }
  xBook(t, 0, 1.02)
}
scenes[3].draw = t => {
  xHeadline(['Time for a', 'private chapter.'], 355, 91, t, 11)
  reveal((t - 13.25) / 0.5, () => text('Meet zk.money.', 96, 643, 44, WHITE, 600))
  orbit(t, 1390, 578)
  xBook(t, smooth((t - 11.35) / 1.8), 1.19)
}
scenes[4].draw = t => {
  const headlineStart = t < 18.5 ? 15 : 18.5
  xHeadline([t < 18.5 ? 'Public at the edges. Private inside.' : 'Your private activity stays private.'], 235, 73, t, headlineStart)
  reveal((t - 15.1) / 0.5, () => {
    text('ETHEREUM', 96, 353, 25, MUTED, 600)
    for (const [y, label] of [[389, 'Deposit'], [584, 'Withdrawal']]) {
      box(96, y, 414, 151, 23, '#181818b0', '#ffffff20')
      text(label, 125, y + 51, 35, WHITE, 600)
      text('Public amount + address', 125, y + 108, 26, MUTED)
    }
    curve([510, 468, 564, 468, 553, 499, 616, 499], '#ad33ff', 2)
    curve([616, 642, 559, 642, 561, 664, 510, 664], '#47b3ff', 2)
  })
  reveal((t - 15.35) / 0.6, () => {
    ctx.save()
    ctx.shadowColor = '#a000ff55'
    ctx.shadowBlur = 50
    box(616, 311, 1208, 484, 34, '#121017', gradient(616, 311, 1208, 484))
    ctx.shadowBlur = 0
    text('PRIVATE', 661, 427, 100, gradient(661, 0, 820), 700)
    text('zk.money', 1775, 403, 34, WHITE, 700, 'right')
    text('Payments between you and your recipient.', 666, 486, 34, WHITE)
    pill('YOU', 667, 530, 144, true)
    pill('RECIPIENT', 1604, 530, 172, true)
    line(830, 552, 1580, 552, '#bfc2d740')
    const x = 840 + ((t - 15) * 0.23 % 1) * 724
    ctx.shadowColor = '#a000ff'
    ctx.shadowBlur = 25
    ctx.beginPath()
    ctx.arc(x, 552, 9, 0, Math.PI * 2)
    ctx.fillStyle = gradient(840, 0, 724)
    ctx.fill()
    ctx.shadowBlur = 0
    line(665, 606, 1775, 606, '#ffffff20')
    for (const [x, name] of [[667, 'Balance'], [1060, 'Amount'], [1450, 'Recipient']]) {
      text(name, x, 659, 32, MUTED)
      text('••••••', x, 738, 46, WHITE, 600)
    }
    ctx.restore()
  })
  reveal((t - 16) / 0.5, () => {
    text('Ethereum sees the withdrawal—not necessarily who’s behind it.', 960, 904, 35, WHITE, 500, 'center')
  })
}
scenes[5].draw = t => {
  xHeadline(['Self-custodial.'], 338, 90, t, 23)
  reveal((t - 23.1) / 0.6, () => text('Private.', 88, 531, 161, gradient(88, 0, 860), 700))
  reveal((t - 23.25) / 0.6, () => text('Built on Aztec.', 96, 643, 43, MUTED))
  orbit(t, 1420, 546)
  const p = ease((t - 23) / 0.9)
  ctx.save()
  ctx.translate(1420, 548 + 50 * (1 - p))
  ctx.rotate(-0.04 * (1 - p))
  const w = 344, h = 744
  ctx.shadowColor = '#a000ff75'
  ctx.shadowBlur = 65
  box(-w / 2 - 7, -h / 2 - 7, w + 14, h + 14, 35, '#181818', '#bfc2d760')
  ctx.shadowBlur = 0
  ctx.beginPath()
  ctx.roundRect(-w / 2, -h / 2, w, h, 27)
  ctx.clip()
  ctx.drawImage(wallet, -w / 2, -h / 2, w, h)
  ctx.restore()
}
scenes[6].draw = t => {
  orbit(t, 1830, 610)
  reveal((t - 28) / 0.7, () => text('Your money.', 96, 354, 118, WHITE, 700))
  reveal((t - 28.15) / 0.7, () => text('Private', 82, 581, 227, gradient(82, 0, 930), 700))
  reveal((t - 28.35) / 0.7, () => {
    text('Make your next chapter yours.', 100, 708, 38, MUTED)
    box(1180, 382, 644, 177, 28, gradient(1180, 382, 644, 177))
    text('Claim a tag', 1215, 438, 32, WHITE)
    text('launch.zk.money', 1215, 508, 46, WHITE, 700)
    text('Explore the privacy model', 1183, 650, 30, MUTED)
    text('docs.zk.money/docs/privacy', 1183, 707, 35, WHITE)
  })
}
window.render = t => {
  ctx.globalAlpha = 1
  xBackground(t)
  const index = scenes.findIndex(s => t >= s.start && t < s.end)
  const scene = scenes[index < 0 ? scenes.length - 1 : index]
  if (index > 0 && t - scene.start < 0.22) {
    const p = smooth((t - scene.start) / 0.22)
    ctx.save()
    ctx.globalAlpha = 1 - p
    scenes[index - 1].draw(scene.start - 0.001)
    ctx.restore()
    ctx.save()
    ctx.globalAlpha = p
    scene.draw(t)
    ctx.restore()
  } else scene.draw(t)
  xChrome(t, scene.note)
}
