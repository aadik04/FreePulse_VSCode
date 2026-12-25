import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { RgbChannels } from './rppg'

export type RgbPixel = {
  red: number
  green: number
  blue: number
}

export function luminance(pixel: RgbPixel): number {
  return 0.299 * pixel.red + 0.587 * pixel.green + 0.114 * pixel.blue
}

function median(values: number[]): number {
  const sorted = [...values].sort((first, second) => first - second)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle]
}

export function filterLuminanceOutliers(pixels: RgbPixel[], deviationMultiplier = 1.5): RgbPixel[] {
  if (pixels.length === 0) return []
  const luminances = pixels.map(luminance)
  const medianLuminance = median(luminances)
  const average = luminances.reduce((sum, value) => sum + value, 0) / luminances.length
  const variance = luminances.reduce((sum, value) => sum + (value - average) ** 2, 0) / luminances.length
  const standardDeviation = Math.sqrt(variance)
  const lower = medianLuminance - deviationMultiplier * standardDeviation
  const upper = medianLuminance + deviationMultiplier * standardDeviation
  return pixels.filter((pixel) => {
    const value = luminance(pixel)
    return value >= lower && value <= upper
  })
}

function averageChannel(pixels: RgbPixel[], channel: keyof RgbPixel): number {
  return pixels.reduce((sum, pixel) => sum + pixel[channel], 0) / pixels.length
}

export function averageRegion(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[],
  indices: number[],
): (RgbChannels & { luminance: number }) | null {
  const points = indices.map((index) => ({
    x: landmarks[index].x * video.videoWidth,
    y: landmarks[index].y * video.videoHeight,
  }))
  const centerX = points.reduce((sum, point) => sum + point.x, 0) / points.length
  const centerY = points.reduce((sum, point) => sum + point.y, 0) / points.length
  points.sort((a, b) => Math.atan2(a.y - centerY, a.x - centerX) - Math.atan2(b.y - centerY, b.x - centerX))
  const left = Math.max(0, Math.floor(Math.min(...points.map((point) => point.x))))
  const top = Math.max(0, Math.floor(Math.min(...points.map((point) => point.y))))
  const width = Math.max(1, Math.ceil(Math.max(...points.map((point) => point.x)) - left))
  const height = Math.max(1, Math.ceil(Math.max(...points.map((point) => point.y)) - top))
  const pixels = context.getImageData(left, top, width, height).data
  const sampledPixels: RgbPixel[] = []

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const sourceX = left + x
      const sourceY = top + y
      let inside = false
      for (let current = 0, previous = points.length - 1; current < points.length; previous = current++) {
        const point = points[current]
        const prior = points[previous]
        const intersects = (point.y > sourceY) !== (prior.y > sourceY)
          && sourceX < ((prior.x - point.x) * (sourceY - point.y)) / (prior.y - point.y) + point.x
        if (intersects) inside = !inside
      }
      if (!inside) continue
      const offset = (y * width + x) * 4
      sampledPixels.push({
        red: pixels[offset],
        green: pixels[offset + 1],
        blue: pixels[offset + 2],
      })
    }
  }

  const filtered = filterLuminanceOutliers(sampledPixels)
  if (filtered.length === 0) return null
  const red = averageChannel(filtered, 'red')
  const green = averageChannel(filtered, 'green')
  const blue = averageChannel(filtered, 'blue')
  return {
    red,
    green,
    blue,
    luminance: luminance({ red, green, blue }),
  }
}
