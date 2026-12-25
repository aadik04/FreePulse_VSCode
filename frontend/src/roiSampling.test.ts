import { describe, expect, it } from 'vitest'
import { filterLuminanceOutliers, luminance, type RgbPixel } from './roiSampling'

describe('filterLuminanceOutliers', () => {
  it('rejects deep-shadow and specular-glare pixels around the median luminance', () => {
    const stablePixels: RgbPixel[] = Array.from({ length: 12 }, () => ({
      red: 120,
      green: 120,
      blue: 120,
    }))
    const pixels = [
      ...stablePixels,
      { red: 5, green: 5, blue: 5 },
      { red: 250, green: 250, blue: 250 },
    ]

    const filtered = filterLuminanceOutliers(pixels)

    expect(filtered).toHaveLength(stablePixels.length)
    expect(filtered.every((pixel) => luminance(pixel) === 120)).toBe(true)
  })

  it('returns an empty list when no pixels are supplied', () => {
    expect(filterLuminanceOutliers([])).toEqual([])
  })
})
