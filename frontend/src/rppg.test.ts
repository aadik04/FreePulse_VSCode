import { describe, expect, it } from 'vitest'
import { estimatePulse, type RgbSample } from './rppg'

function pulseSamples(durationSeconds: number, frequencyHz = 1.2): RgbSample[] {
  const samples: RgbSample[] = []
  for (let timestamp = 0; timestamp <= durationSeconds * 1000; timestamp += 100) {
    const phase = 2 * Math.PI * frequencyHz * timestamp / 1000
    samples.push({
      timestamp,
      red: 120 + 2 * Math.sin(phase),
      green: 120 + 1.5 * Math.sin(phase + Math.PI / 2),
      blue: 120 + Math.sin(phase + Math.PI),
    })
  }
  return samples
}

describe('estimatePulse', () => {
  it('estimates BPM from a measurable POS signal over a full capture window', () => {
    const now = 20_000
    const estimate = estimatePulse(pulseSamples(20), now)

    expect(estimate.bpm).not.toBeNull()
    expect(estimate.bpm).toBeGreaterThanOrEqual(70)
    expect(estimate.bpm).toBeLessThanOrEqual(74)
    expect(estimate.signal.length).toBeGreaterThan(50)
  })

  it('rejects slow lighting drift and high-frequency color noise', () => {
    const samples = pulseSamples(20).map((sample) => {
      const seconds = sample.timestamp / 1000
      const drift = 12 * Math.sin(2 * Math.PI * 0.15 * seconds)
      const noise = Math.sin(2 * Math.PI * 4.5 * seconds)
      return {
        ...sample,
        red: sample.red + drift + noise * 0.5,
        green: sample.green + drift + noise,
        blue: sample.blue + drift + noise * 0.7,
      }
    })
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBe(72)
    expect(estimate.quality).toBe('usable')
  })

  it('does not present a BPM without at least eighteen seconds of measurements', () => {
    const estimate = estimatePulse(pulseSamples(17), 17_000)

    expect(estimate.bpm).toBeNull()
    expect(estimate.quality).toBe('warming')
    expect(estimate.message).toContain('1 second')
  })

  it('explains when a flat signal cannot support a BPM estimate', () => {
    const samples = pulseSamples(20).map((sample) => ({ ...sample, red: 120, green: 120, blue: 120 }))
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBeNull()
    expect(estimate.quality).toBe('weak')
    expect(estimate.message).toContain('too flat')
  })

  it('uses a strong spatially fused signal when multiple regional traces are present', () => {
    const samples = pulseSamples(20).map((sample) => ({
      ...sample,
      regions: {
        Forehead: { red: 120, green: 120, blue: 120 },
        'Left cheek': { red: 120, green: 120, blue: 120 },
        'Right cheek': { red: 120, green: 120, blue: 120 },
      },
    }))
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBe(72)
    expect(estimate.quality).toBe('usable')
    expect(estimate.message).toContain('spatially fused')
  })

  it('rejects a scan with a long sample gap', () => {
    const samples = pulseSamples(20).filter((sample) => sample.timestamp < 10_000 || sample.timestamp >= 10_500)
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBeNull()
    expect(estimate.quality).toBe('weak')
    expect(estimate.message).toContain('interrupted')
  })

  it('fuses agreeing regions and reports a divergent region separately', () => {
    const samples = pulseSamples(20).map((sample) => {
      const timestamp = sample.timestamp
      const region = (frequencyHz: number) => {
        const phase = 2 * Math.PI * frequencyHz * timestamp / 1000
        return {
          red: 120 + 2 * Math.sin(phase),
          green: 120 + 1.5 * Math.sin(phase + Math.PI / 2),
          blue: 120 + Math.sin(phase + Math.PI),
        }
      }
      return {
        ...sample,
        red: 120,
        green: 120,
        blue: 120,
        regions: {
          Forehead: region(1.2),
          'Left cheek': region(1.23),
          'Right cheek': region(2.4),
        },
      }
    })
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBe(73)
    expect(estimate.quality).toBe('usable')
    expect(estimate.regions).toHaveLength(3)
    expect(estimate.regions?.find((region) => region.name === 'Right cheek')?.bpm).toBe(144)
  })

  it('withholds the fused BPM when no two regions agree', () => {
    const rates = [1.2, 1.8, 2.4]
    const samples = pulseSamples(20).map((sample) => ({
      ...sample,
      red: 120,
      green: 120,
      blue: 120,
      regions: Object.fromEntries(
        (['Forehead', 'Left cheek', 'Right cheek'] as const).map((name, index) => {
          const phase = 2 * Math.PI * rates[index] * sample.timestamp / 1000
          return [name, {
            red: 120 + 2 * Math.sin(phase),
            green: 120 + 1.5 * Math.sin(phase + Math.PI / 2),
            blue: 120 + Math.sin(phase + Math.PI),
          }]
        }),
      ),
    }))
    const estimate = estimatePulse(samples, 20_000)

    expect(estimate.bpm).toBeNull()
    expect(estimate.quality).toBe('weak')
    expect(estimate.message).toContain('did not agree')
  })
})
