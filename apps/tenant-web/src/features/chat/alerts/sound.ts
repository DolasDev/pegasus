let ctx: AudioContext | null = null

/**
 * A short two-note chime, generated so there is no audio file to ship. Browsers
 * block sound until the user has clicked in the page; then this does nothing.
 */
export async function playChime(): Promise<void> {
  if (typeof AudioContext === 'undefined') return
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') {
      // resume() stays pending while blocked, so don't wait on it: a chime
      // queued now would otherwise sound at some later click.
      void ctx.resume().catch(() => {})
      await new Promise((r) => setTimeout(r, 100))
    }
    if (ctx.state !== 'running') return
    const start = ctx.currentTime
    for (const [i, hz] of [660, 880].entries()) {
      const at = start + i * 0.12
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.25)
      osc.connect(gain).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + 0.26)
    }
  } catch {
    // Sound is a nicety; never let it break the page.
  }
}
