export type RegionName = 'Forehead' | 'Left cheek' | 'Right cheek'

export type RgbChannels = {
  red: number
  green: number
  blue: number
}

export type RgbSample = RgbChannels & {
  timestamp: number
  regions?: Partial<Record<RegionName, RgbChannels | null>>
}

export type RegionPulseEstimate = {
  name: RegionName
  bpm: number | null
  quality: 'warming' | 'weak' | 'usable'
  signal: number[]
  prominenceDb: number | null
}

export type PulseEstimate = {
  bpm: number | null
  quality: 'warming' | 'weak' | 'usable'
  signal: number[]
  sampleRate: number
  message: string
  prominenceDb?: number | null
  regions?: RegionPulseEstimate[]
}

const MIN_DURATION_SECONDS = 18
const MAX_WINDOW_SECONDS = 20
const POS_WINDOW_SECONDS = 1.6
const LOW_CUTOFF_HZ = 0.7
const HIGH_CUTOFF_HZ = 3.5
const REGION_CONSENSUS_TOLERANCE_BPM = 3
const REGION_NAMES: RegionName[] = ['Forehead', 'Left cheek', 'Right cheek']

function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function standardDeviation(values: number[]) {
  const average = mean(values)
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)))
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function interpolate(samples: RgbSample[], timestamp: number): RgbSample {
  const upper = samples.findIndex((sample) => sample.timestamp >= timestamp)
  if (upper === -1) return samples[samples.length - 1]
  if (upper === 0) return samples[0]
  const lower = upper - 1
  const first = samples[lower]
  const second = samples[upper]
  const ratio = (timestamp - first.timestamp) / (second.timestamp - first.timestamp)
  return {
    timestamp,
    red: first.red + (second.red - first.red) * ratio,
    green: first.green + (second.green - first.green) * ratio,
    blue: first.blue + (second.blue - first.blue) * ratio,
  }
}

function posSignal(samples: RgbSample[], sampleRate: number) {
  const windowSize = Math.max(8, Math.round(POS_WINDOW_SECONDS * sampleRate))
  const step = Math.max(1, Math.floor(windowSize / 2))
  const output = new Array<number>(samples.length).fill(0)
  const weights = new Array<number>(samples.length).fill(0)

  for (let start = 0; start < samples.length; start += step) {
    const end = Math.min(samples.length, start + windowSize)
    if (end - start < Math.max(8, Math.floor(windowSize * 0.75))) break
    const window = samples.slice(start, end)
    const redMean = mean(window.map((sample) => sample.red))
    const greenMean = mean(window.map((sample) => sample.green))
    const blueMean = mean(window.map((sample) => sample.blue))
    if (redMean <= 0 || greenMean <= 0 || blueMean <= 0) continue

    const s1 = window.map((sample) => sample.green / greenMean - sample.blue / blueMean)
    const s2 = window.map((sample) =>
      sample.green / greenMean + sample.blue / blueMean - 2 * sample.red / redMean,
    )
    const s2Deviation = standardDeviation(s2)
    if (s2Deviation < 1e-8) continue
    const alpha = standardDeviation(s1) / s2Deviation
    const projected = s1.map((value, index) => value + alpha * s2[index])

    for (let index = 0; index < projected.length; index += 1) {
      const position = start + index
      const weight = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, projected.length - 1))
      output[position] += projected[index] * weight
      weights[position] += weight
    }
    if (end === samples.length) break
  }

  return output.map((value, index) => (weights[index] > 1e-6 ? value / weights[index] : 0))
}

function detrend(signal: number[], sampleRate: number) {
  const radius = Math.max(2, Math.round(sampleRate * 0.6))
  return signal.map((value, index) => {
    const start = Math.max(0, index - radius)
    const end = Math.min(signal.length, index + radius + 1)
    let baseline = 0
    for (let cursor = start; cursor < end; cursor += 1) baseline += signal[cursor]
    return value - baseline / (end - start)
  })
}

type BiquadCoefficients = {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

function butterworthCoefficients(cutoff: number, sampleRate: number, highpass: boolean): BiquadCoefficients {
  const omega = (2 * Math.PI * cutoff) / sampleRate
  const cosine = Math.cos(omega)
  const alpha = Math.sin(omega) / Math.SQRT2
  const a0 = 1 + alpha
  const b0 = highpass ? (1 + cosine) / 2 : (1 - cosine) / 2
  const b1 = highpass ? -(1 + cosine) : 1 - cosine
  const b2 = b0
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: (-2 * cosine) / a0,
    a2: (1 - alpha) / a0,
  }
}

function applyBiquad(values: number[], coefficients: BiquadCoefficients) {
  let input1 = 0
  let input2 = 0
  let output1 = 0
  let output2 = 0
  return values.map((value) => {
    const output = coefficients.b0 * value
      + coefficients.b1 * input1
      + coefficients.b2 * input2
      - coefficients.a1 * output1
      - coefficients.a2 * output2
    input2 = input1
    input1 = value
    output2 = output1
    output1 = output
    return output
  })
}

function bandpass(signal: number[], sampleRate: number) {
  const highpass = butterworthCoefficients(LOW_CUTOFF_HZ, sampleRate, true)
  const lowpass = butterworthCoefficients(HIGH_CUTOFF_HZ, sampleRate, false)
  const forward = applyBiquad(applyBiquad(signal, highpass), lowpass)
  const reverse = applyBiquad(applyBiquad([...forward].reverse(), highpass), lowpass)
  return reverse.reverse()
}

function findPulsePeak(signal: number[], sampleRate: number) {
  const frequencies: number[] = []
  const powers: number[] = []
  const duration = signal.length / sampleRate
  const frequencyStep = 1 / (duration * 4)
  const windowed = signal.map((value, index) =>
    value * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, signal.length - 1))),
  )

  for (let frequency = LOW_CUTOFF_HZ; frequency <= HIGH_CUTOFF_HZ; frequency += frequencyStep) {
    let real = 0
    let imaginary = 0
    for (let index = 0; index < windowed.length; index += 1) {
      const angle = (2 * Math.PI * frequency * index) / sampleRate
      real += windowed[index] * Math.cos(angle)
      imaginary -= windowed[index] * Math.sin(angle)
    }
    frequencies.push(frequency)
    powers.push(real * real + imaginary * imaginary)
  }

  let peakIndex = 0
  for (let index = 1; index < powers.length; index += 1) {
    if (powers[index] > powers[peakIndex]) peakIndex = index
  }
  if (!powers.length || powers[peakIndex] <= 1e-12) return null

  const background = powers.filter((_, index) => Math.abs(frequencies[index] - frequencies[peakIndex]) > 0.12)
  const noiseFloor = median(background)
  const prominenceDb = 10 * Math.log10(powers[peakIndex] / Math.max(noiseFloor, 1e-12))
  const left = Math.log(Math.max(powers[Math.max(0, peakIndex - 1)], 1e-12))
  const center = Math.log(Math.max(powers[peakIndex], 1e-12))
  const right = Math.log(Math.max(powers[Math.min(powers.length - 1, peakIndex + 1)], 1e-12))
  const denominator = left - 2 * center + right
  const offset = denominator === 0 ? 0 : Math.max(-1, Math.min(1, 0.5 * (left - right) / denominator))
  const refinedFrequency = Math.min(
    HIGH_CUTOFF_HZ,
    Math.max(LOW_CUTOFF_HZ, frequencies[peakIndex] + offset * frequencyStep),
  )

  return {
    bpm: Math.round(refinedFrequency * 60),
    prominenceDb,
  }
}

function analyzeSamples(samples: RgbSample[], now: number): PulseEstimate {
  const recent = samples.filter((sample) => now - sample.timestamp <= MAX_WINDOW_SECONDS * 1000)
  if (recent.length < 2) {
    return {
      bpm: null,
      quality: 'warming',
      signal: [],
      sampleRate: 0,
      message: 'Insufficient facial color samples were captured. Keep your face visible and repeat the scan.',
    }
  }

  const intervals = recent.slice(1).map((sample, index) => sample.timestamp - recent[index].timestamp)
  const interval = median(intervals)
  const sampleRate = 1000 / interval
  const duration = (recent[recent.length - 1].timestamp - recent[0].timestamp) / 1000
  const remainingSeconds = Math.ceil(MIN_DURATION_SECONDS - duration)
  if (sampleRate < 8 || intervals.some((gap) => gap > 400)) {
    return {
      bpm: null,
      quality: duration < MIN_DURATION_SECONDS ? 'warming' : 'weak',
      signal: [],
      sampleRate,
      message: duration < MIN_DURATION_SECONDS
        ? `Collecting a continuous signal — ${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'} of valid data needed.`
        : 'Measurements were interrupted. Keep your face visible and hold still for the full scan.',
    }
  }
  if (duration < MIN_DURATION_SECONDS) {
    return {
      bpm: null,
      quality: 'warming',
      signal: [],
      sampleRate,
      message: `Collecting a continuous signal — ${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'} of valid data needed.`,
    }
  }

  const count = Math.floor(duration * sampleRate) + 1
  const uniform: RgbSample[] = []
  for (let index = 0; index < count; index += 1) {
    uniform.push(interpolate(recent, recent[0].timestamp + (index * 1000) / sampleRate))
  }
  const signal = bandpass(detrend(posSignal(uniform, sampleRate), sampleRate), sampleRate)
  const deviation = standardDeviation(signal)
  if (!Number.isFinite(deviation) || deviation < 1e-6) {
    return {
      bpm: null,
      quality: 'weak',
      signal,
      sampleRate,
      message: 'Facial color signal is too flat. Improve lighting and keep your face centered.',
    }
  }

  const edgeSamples = Math.round(sampleRate)
  const analysisSignal = signal.slice(edgeSamples, signal.length - edgeSamples)
  const peak = findPulsePeak(analysisSignal, sampleRate)
  if (!peak) {
    return {
      bpm: null,
      quality: 'weak',
      signal,
      sampleRate,
      message: 'No clear pulse-frequency peak. Improve lighting and minimize movement.',
    }
  }
  const quality = peak.prominenceDb >= 5 ? 'usable' : 'weak'
  return {
    bpm: peak.bpm,
    quality,
    signal,
    sampleRate,
    prominenceDb: peak.prominenceDb,
    message: quality === 'usable'
      ? 'A pulse-frequency peak was found. This is supporting evidence, not proof of authenticity.'
      : 'The pulse-frequency peak is weak. Improve lighting and minimize movement before repeating the scan.',
  }
}

export function estimatePulse(samples: RgbSample[], now: number): PulseEstimate {
  const estimate = analyzeSamples(samples, now)
  if (!samples.some((sample) => sample.regions)) return estimate

  const regions = REGION_NAMES.map((name): RegionPulseEstimate => {
    const regionSamples = samples.flatMap((sample) => {
      const channels = sample.regions?.[name]
      return channels ? [{ timestamp: sample.timestamp, ...channels }] : []
    })
    const regionalEstimate = analyzeSamples(regionSamples, now)
    return {
      name,
      bpm: regionalEstimate.bpm,
      quality: regionalEstimate.quality,
      signal: regionalEstimate.signal,
      prominenceDb: regionalEstimate.prominenceDb ?? null,
    }
  })
  const measuredRegions = regions.filter((region) => region.signal.length > 0)
  if (estimate.quality === 'usable' && measuredRegions.length >= 2) {
    return {
      ...estimate,
      regions,
      message: 'A clear pulse peak was found in the spatially fused signal from multiple facial regions. Regional traces are shown separately.',
    }
  }

  const usable = regions.filter(
    (region): region is RegionPulseEstimate & { bpm: number } => region.quality === 'usable' && region.bpm !== null,
  )

  if (usable.length < 2) {
    return {
      ...estimate,
      bpm: null,
      quality: 'weak',
      regions,
      message: 'Not enough facial regions produced a clear pulse signal. Improve lighting and repeat the scan.',
    }
  }

  const orderedUsable = [...usable].sort((first, second) => first.bpm - second.bpm)
  const consensus = orderedUsable
    .map((start, index) =>
      orderedUsable.slice(index).filter((region) => region.bpm - start.bpm <= REGION_CONSENSUS_TOLERANCE_BPM),
    )
    .sort((first, second) => second.length - first.length)[0]
  if (consensus.length < 2) {
    return {
      ...estimate,
      bpm: null,
      quality: 'weak',
      regions,
      message: `Regional pulse estimates did not agree within ${REGION_CONSENSUS_TOLERANCE_BPM} BPM. Hold still and repeat the scan.`,
    }
  }

  return {
    ...estimate,
    bpm: Math.round(median(consensus.map((region) => region.bpm))),
    quality: 'usable',
    regions,
    message: `Two or more facial regions agree within ${REGION_CONSENSUS_TOLERANCE_BPM} BPM. ${estimate.message}`,
  }
}
