import type { NormalizedLandmark } from '@mediapipe/tasks-vision'

export type MotionSample = {
  timestamp: number
  normalizedDisplacement: number
}

export const MOTION_JITTER_THRESHOLD = 0.12

const ANCHOR_INDICES = [6, 133, 362]

export function getInterocularDistance(landmarks: NormalizedLandmark[]): number {
  const left = landmarks[133]
  const right = landmarks[362]
  return Math.hypot(right.x - left.x, right.y - left.y)
}

export function getAnchorPoint(landmarks: NormalizedLandmark[]): { x: number; y: number } {
  const anchors = ANCHOR_INDICES.map((index) => landmarks[index])
  return {
    x: anchors.reduce((sum, anchor) => sum + anchor.x, 0) / anchors.length,
    y: anchors.reduce((sum, anchor) => sum + anchor.y, 0) / anchors.length,
  }
}

export function getNormalizedAnchorDisplacement(
  previous: { x: number; y: number },
  current: { x: number; y: number },
  interocularDistance: number,
): number {
  if (interocularDistance <= 0) return 0
  return Math.hypot(current.x - previous.x, current.y - previous.y) / interocularDistance
}

export function detectExcessiveMotion(
  samples: MotionSample[],
  now: number,
  threshold = MOTION_JITTER_THRESHOLD,
): boolean {
  return samples
    .filter((sample) => now - sample.timestamp <= 1000)
    .some((sample) => sample.normalizedDisplacement > threshold)
}

export function addActiveCaptureTime(
  elapsedMilliseconds: number,
  previousFrameTimestamp: number,
  currentFrameTimestamp: number,
): number {
  if (previousFrameTimestamp <= 0) return elapsedMilliseconds
  return elapsedMilliseconds + Math.max(0, currentFrameTimestamp - previousFrameTimestamp)
}

export function canFinishCapture(
  facePresent: boolean,
  faceCentered: boolean,
  lighting: 'UNKNOWN' | 'OK' | 'LOW_LIGHT' | 'OVEREXPOSED',
  motion: 'STABLE' | 'EXCESSIVE_MOTION',
  elapsedMilliseconds: number,
  durationMilliseconds: number,
): boolean {
  return facePresent
    && faceCentered
    && lighting === 'OK'
    && motion === 'STABLE'
    && elapsedMilliseconds >= durationMilliseconds
}

export function isFaceCentered(landmarks: NormalizedLandmark[]): boolean {
  const nose = landmarks[1]
  const interocularDistance = getInterocularDistance(landmarks)
  return nose.x >= 0.2 && nose.x <= 0.8
    && nose.y >= 0.15 && nose.y <= 0.85
    && interocularDistance >= 0.04
    && interocularDistance <= 0.45
}
