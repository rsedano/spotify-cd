// Made-up album covers drawn on a canvas, so the marketing images show no real artwork.
;(function () {
  const size = 600

  function canvas() {
    const c = document.createElement('canvas')
    c.width = c.height = size
    return [c, c.getContext('2d')]
  }

  /** "Neon Harbor": a synthwave sunset over a grid sea. */
  function neon() {
    const [c, g] = canvas()
    const sky = g.createLinearGradient(0, 0, 0, size)
    sky.addColorStop(0, '#120b2e')
    sky.addColorStop(0.45, '#5b1a73')
    sky.addColorStop(0.62, '#ff4f7b')
    sky.addColorStop(0.62, '#170a33')
    sky.addColorStop(1, '#0a0620')
    g.fillStyle = sky
    g.fillRect(0, 0, size, size)
    for (let i = 0; i < 70; i++) {
      g.fillStyle = `rgba(255,255,255,${0.2 + Math.random() * 0.6})`
      g.fillRect(Math.random() * size, Math.random() * size * 0.4, 2, 2)
    }
    const horizon = size * 0.62
    const sun = g.createLinearGradient(0, horizon - 230, 0, horizon)
    sun.addColorStop(0, '#ffe66b')
    sun.addColorStop(1, '#ff3d81')
    g.save()
    g.beginPath()
    g.arc(size / 2, horizon, 190, Math.PI, 0)
    g.clip()
    g.fillStyle = sun
    g.fillRect(0, 0, size, horizon)
    g.fillStyle = '#5b1a73'
    for (let i = 0; i < 6; i++) g.fillRect(0, horizon - 22 - i * 26, size, 4 + i * 1.6)
    g.restore()
    g.strokeStyle = 'rgba(255,79,200,.75)'
    g.lineWidth = 2
    for (let i = -12; i <= 12; i++) {
      g.beginPath()
      g.moveTo(size / 2 + i * 14, horizon)
      g.lineTo(size / 2 + i * 90, size)
      g.stroke()
    }
    for (let i = 1; i < 9; i++) {
      const y = horizon + Math.pow(i / 8, 2) * (size - horizon)
      g.beginPath()
      g.moveTo(0, y)
      g.lineTo(size, y)
      g.stroke()
    }
    g.fillStyle = '#fff'
    g.font = '800 54px Futura, "Avenir Next", sans-serif'
    g.textAlign = 'center'
    g.shadowColor = '#ff3df5'
    g.shadowBlur = 18
    g.fillText('NEON HARBOR', size / 2, 96)
    return c.toDataURL('image/jpeg', 0.92)
  }

  /** "Paper Moons": soft overlapping circles on paper. */
  function paper() {
    const [c, g] = canvas()
    g.fillStyle = '#f3ead8'
    g.fillRect(0, 0, size, size)
    const shapes = [
      ['#e9724c', 190, 230, 150],
      ['#255f85', 380, 330, 170],
      ['#f2c14e', 300, 160, 90],
      ['#5d9c59', 170, 430, 80]
    ]
    g.globalCompositeOperation = 'multiply'
    for (const [color, x, y, r] of shapes) {
      g.fillStyle = color
      g.beginPath()
      g.arc(x, y, r, 0, Math.PI * 2)
      g.fill()
    }
    g.globalCompositeOperation = 'source-over'
    g.fillStyle = '#2b2b2b'
    g.font = 'italic 600 44px Georgia, serif'
    g.fillText('Paper Moons', 40, 560)
    return c.toDataURL('image/jpeg', 0.92)
  }

  /** "Low Tide": layered waves at dusk. */
  function tide() {
    const [c, g] = canvas()
    const sky = g.createLinearGradient(0, 0, 0, size)
    sky.addColorStop(0, '#ffb88c')
    sky.addColorStop(0.5, '#de6262')
    sky.addColorStop(1, '#2c3e70')
    g.fillStyle = sky
    g.fillRect(0, 0, size, size)
    const colors = ['#3b5d9a', '#2f4b82', '#243b6b', '#1b2d55', '#142244']
    colors.forEach((color, i) => {
      g.fillStyle = color
      g.beginPath()
      const base = 300 + i * 60
      g.moveTo(0, size)
      for (let x = 0; x <= size; x += 10) g.lineTo(x, base + Math.sin(x / 55 + i * 1.7) * (16 + i * 4))
      g.lineTo(size, size)
      g.fill()
    })
    g.fillStyle = 'rgba(255,255,255,.92)'
    g.font = '700 46px "Avenir Next", Helvetica, sans-serif'
    g.textAlign = 'right'
    g.fillText('LOW TIDE', size - 36, 80)
    return c.toDataURL('image/jpeg', 0.92)
  }

  const covers = { neon, paper, tide }
  const cache = {}
  window.makeCover = (name) => (cache[name] ??= (covers[name] ?? neon)())
})()
