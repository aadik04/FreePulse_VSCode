import { describe, expect, it } from 'vitest'
import {
  addActiveCaptureTime,
  canFinishCapture,
  detectExcessiveMotion,
  isFaceCentered,
  type MotionSample,
} from './diagnostics'
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'

describe('detectExcessiveMotion', () => {
  it('flags normalized displacement above the tremor threshold', () => {
    const samples: MotionSample[] = [
      { timestamp: 900, normalizedDisplacement: 0.11 },
      { timestamp: 950, normalizedDisplacement: 0.13 },
    ]

    expect(detectExcessiveMotion(samples, 1000)).toBe(true)
  })

  it('allows mild tremor movement for older adults', () => {
    const samples: MotionSample[] = [
      { timestamp: 950, normalizedDisplacement: 0.08 },
    ]

    expect(detectExcessiveMotion(samples, 1000)).toBe(false)
  })

  describe('isFaceCentered', () => {
    it('accepts a clearly visible face that is slightly off-center', () => {
      const landmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }))
      landmarks[1] = { x: 0.25, y: 0.25, z: 0 }
      landmarks[133] = { x: 0.42, y: 0.5, z: 0 }
      landmarks[362] = { x: 0.58, y: 0.5, z: 0 }

      expect(isFaceCentered(landmarks as NormalizedLandmark[])).toBe(true)
    })

    describe('addActiveCaptureTime', () => {
      it('does not advance the capture timer while the face is missing', () => {
        const elapsedBeforePause = 5000
        const elapsedAfterPause = addActiveCaptureTime(elapsedBeforePause, 0, 10_000)

        expect(elapsedAfterPause).toBe(elapsedBeforePause)
      })

      describe('canFinishCapture', () => {
        it('does not complete a capture when the face is missing', () => {
          expect(canFinishCapture(false, false, 'UNKNOWN', 'STABLE', 20_000, 20_000)).toBe(false)
        })

        it('completes only with a present, centered, stable face and good lighting', () => {
          expect(canFinishCapture(true, true, 'OK', 'STABLE', 20_000, 20_000)).toBe(true)
        })
      })

      it('adds only the time between valid face frames', () => {
        expect(addActiveCaptureTime(5000, 1000, 1100)).toBe(5100)
      })
    })
  })

  it('ignores motion samples outside the rolling one-second window', () => {
    const samples: MotionSample[] = [
      { timestamp: 0, normalizedDisplacement: 0.2 },
      { timestamp: 1000, normalizedDisplacement: 0.02 },
    ]

    expect(detectExcessiveMotion(samples, 1001)).toBe(false)
  })
})
