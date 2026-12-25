import { useEffect, useRef, useState } from 'react'
import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { Activity, ChevronRight, CircleDot, LockKeyhole, Pause, Play, ShieldCheck, Video, Volume2, VolumeX } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import { estimatePulse, type PulseEstimate, type RgbChannels, type RgbSample } from './rppg'
import {
  addActiveCaptureTime,
  canFinishCapture,
  detectExcessiveMotion,
  getAnchorPoint,
  getInterocularDistance,
  getNormalizedAnchorDisplacement,
  isFaceCentered,
  type MotionSample,
} from './diagnostics'
import { averageRegion } from './roiSampling'
import { useVoiceGuidance } from './useVoiceGuidance'

type View = 'home' | 'analysis'
type ScanStatus = 'ready' | 'starting' | 'scanning' | 'complete'
type LightingStatus = 'UNKNOWN' | 'OK' | 'LOW_LIGHT' | 'OVEREXPOSED'
type MotionStatus = 'STABLE' | 'EXCESSIVE_MOTION'

type Diagnostics = {
  facePresent: boolean
  faceCentered: boolean
  lighting: LightingStatus
  motion: MotionStatus
}
const SCAN_DURATION_SECONDS = 20

type RegionSample = {
  name: 'Forehead' | 'Left cheek' | 'Right cheek'
  color: string
  value: number
}

const EMPTY_ESTIMATE: PulseEstimate = {
  bpm: null,
  quality: 'warming',
  signal: [],
  sampleRate: 0,
  message: 'A final pulse estimate will be calculated after the fixed 20-second scan.',
}
const EMPTY_REGIONS: RegionSample[] = [
  { name: 'Forehead', color: '#55d6be', value: 0 },
  { name: 'Left cheek', color: '#64a8ff', value: 0 },
  { name: 'Right cheek', color: '#64a8ff', value: 0 },
]

const FOREHEAD = [10, 109, 67, 69, 104, 54]
const LEFT_CHEEK = [118, 119, 100, 126, 209, 227]
const RIGHT_CHEEK = [347, 348, 329, 355, 429, 448]

const INITIAL_DIAGNOSTICS: Diagnostics = {
  facePresent: false,
  faceCentered: false,
  lighting: 'UNKNOWN',
  motion: 'STABLE',
}

function getGuidancePrompt(
  diagnostics: Diagnostics,
  scanStatus: ScanStatus,
  pulseEstimate: PulseEstimate,
): string {
  if (scanStatus === 'complete') {
    return pulseEstimate.bpm == null
      ? 'Scan complete. A reliable heart rate could not be determined.'
      : `Scan complete. Your heart rate is ${pulseEstimate.bpm} beats per minute.`
  }
  if (!diagnostics.facePresent || !diagnostics.faceCentered) {
    return 'Please center your face in the camera frame.'
  }
  if (diagnostics.lighting === 'LOW_LIGHT') {
    return 'Lighting is too dim. Please face a brighter light.'
  }
  if (diagnostics.lighting === 'OVEREXPOSED') {
    return 'Lighting is too bright. Please reduce the light on your face.'
  }
  if (diagnostics.motion === 'EXCESSIVE_MOTION') {
    return 'Hold as steady as you can for an accurate reading.'
  }
  return 'Hold still, measuring your heart rate now.'
}

function drawRegion(context: CanvasRenderingContext2D, video: HTMLVideoElement, landmarks: NormalizedLandmark[], indices: number[], color: string) {
  const points = indices.map((index) => ({ x: (1 - landmarks[index].x) * video.videoWidth, y: landmarks[index].y * video.videoHeight }))
  const centerX = points.reduce((sum, point) => sum + point.x, 0) / points.length
  const centerY = points.reduce((sum, point) => sum + point.y, 0) / points.length
  points.sort((a, b) => Math.atan2(a.y - centerY, a.x - centerX) - Math.atan2(b.y - centerY, b.x - centerX))
  context.beginPath()
  points.forEach((point, position) => {
    if (position === 0) context.moveTo(point.x, point.y)
    else context.lineTo(point.x, point.y)
  })
  context.closePath()
  context.strokeStyle = color
  context.lineWidth = 2
  context.fillStyle = `${color}22`
  context.fill()
  context.stroke()
}

function formatWaveform(signal: number[]) {
  const average = signal.reduce((sum, value) => sum + value, 0) / signal.length
  const deviation = Math.sqrt(signal.reduce((sum, value) => sum + (value - average) ** 2, 0) / signal.length)
  if (!Number.isFinite(deviation) || deviation < 1e-12) {
    return signal.slice(-240).map((_, point) => ({ point, value: 0 }))
  }
  return signal.slice(-240).map((value, point) => ({
    point,
    value: Math.max(-3, Math.min(3, (value - average) / deviation)),
  }))
}

function App() {
  const [view, setView] = useState<View>('home')
  const [cameraState, setCameraState] = useState<'idle' | 'requesting' | 'active' | 'error'>('idle')
  const [scanStatus, setScanStatus] = useState<ScanStatus>('ready')
  const [trackingState, setTrackingState] = useState<'waiting' | 'tracking' | 'lost'>('waiting')
  const [error, setError] = useState('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedDevice, setSelectedDevice] = useState('')
  const [duration, setDuration] = useState(0)
  const [frameRate, setFrameRate] = useState(0)
  const [blinkCount, setBlinkCount] = useState(0)
  const [pulseEstimate, setPulseEstimate] = useState<PulseEstimate>(EMPTY_ESTIMATE)
  const [regions, setRegions] = useState<RegionSample[]>(EMPTY_REGIONS)
  const [waveform, setWaveform] = useState<{ point: number; value: number }[]>([])
  const [diagnostics, setDiagnostics] = useState<Diagnostics>(INITIAL_DIAGNOSTICS)
  const [voiceEnabled, setVoiceEnabled] = useState(true)

  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const landmarkerRef = useRef<FaceLandmarker | null>(null)
  const frameRef = useRef<number>(0)
  const scanElapsedRef = useRef(0)
  const lastScanFrameRef = useRef(0)
  const frameTimesRef = useRef<number[]>([])
  const samplesRef = useRef<RgbSample[]>([])
  const lastSampleRef = useRef(0)
  const lastUiUpdateRef = useRef(0)
  const lastDiagnosticUpdateRef = useRef(0)
  const smoothedLandmarksRef = useRef<NormalizedLandmark[] | null>(null)
  const blinkClosedRef = useRef(false)
  const diagnosticsRef = useRef<Diagnostics>(INITIAL_DIAGNOSTICS)
  const previousAnchorRef = useRef<{ x: number; y: number } | null>(null)
  const motionHistoryRef = useRef<MotionSample[]>([])
  const scanStartedRef = useRef(false)
  const { speak, cancel, isSpeaking } = useVoiceGuidance(voiceEnabled)
  const guidancePrompt = getGuidancePrompt(diagnostics, scanStatus, pulseEstimate)

  const stopCamera = () => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current)
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraState('idle')
    setScanStatus('ready')
    setTrackingState('waiting')
    setDuration(0)
    setFrameRate(0)
    setBlinkCount(0)
    setPulseEstimate(EMPTY_ESTIMATE)
    setRegions(EMPTY_REGIONS)
    setWaveform([])
    samplesRef.current = []
    frameTimesRef.current = []
    smoothedLandmarksRef.current = null
    blinkClosedRef.current = false
    lastSampleRef.current = 0
    lastDiagnosticUpdateRef.current = 0
    scanElapsedRef.current = 0
    lastScanFrameRef.current = 0
    previousAnchorRef.current = null
    motionHistoryRef.current = []
    scanStartedRef.current = false
    diagnosticsRef.current = INITIAL_DIAGNOSTICS
    setDiagnostics(INITIAL_DIAGNOSTICS)
  }

  useEffect(() => () => stopCamera(), [])

  useEffect(() => {
    speak(guidancePrompt)
  }, [guidancePrompt, speak])

  const finishScan = () => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current)
    frameRef.current = 0
    const estimate = estimatePulse(samplesRef.current, performance.now())
    setPulseEstimate(estimate)
    setWaveform(formatWaveform(estimate.signal))
    setDuration(SCAN_DURATION_SECONDS)
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraState('idle')
    setScanStatus('complete')
    scanStartedRef.current = false
  }

  const processFrames = () => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || !landmarkerRef.current) return
    const context = canvas.getContext('2d')
    if (!context) return
    if (!video.videoWidth || !video.videoHeight) {
      frameRef.current = requestAnimationFrame(processFrames)
      return
    }
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    if (!scratchCanvasRef.current) scratchCanvasRef.current = document.createElement('canvas')
    const scratch = scratchCanvasRef.current
    scratch.width = video.videoWidth
    scratch.height = video.videoHeight
    const scratchContext = scratch.getContext('2d', { willReadFrequently: true })

    const now = performance.now()
    const elapsed = scanElapsedRef.current / 1000
    frameTimesRef.current.push(now)
    frameTimesRef.current = frameTimesRef.current.filter((time) => now - time <= 1000)
    if (now - lastUiUpdateRef.current >= 250) {
      setDuration(elapsed)
      setFrameRate(frameTimesRef.current.length)
      lastUiUpdateRef.current = now
    }
    context.clearRect(0, 0, canvas.width, canvas.height)
    const result = landmarkerRef.current.detectForVideo(video, now)

    if (result.faceLandmarks.length > 0) {
      setTrackingState('tracking')
      const rawLandmarks = result.faceLandmarks[0]
      const previousLandmarks = smoothedLandmarksRef.current
      const landmarks = previousLandmarks
        ? rawLandmarks.map((landmark, index) => {
          const previous = previousLandmarks[index]
          const alpha = 0.65
          return {
            ...landmark,
            x: previous.x * (1 - alpha) + landmark.x * alpha,
            y: previous.y * (1 - alpha) + landmark.y * alpha,
          }
        })
        : rawLandmarks
      smoothedLandmarksRef.current = landmarks
      const faceCentered = isFaceCentered(landmarks)
      const anchor = getAnchorPoint(landmarks)
      const interocularDistance = getInterocularDistance(landmarks)
      const previousAnchor = previousAnchorRef.current
      if (previousAnchor) {
        motionHistoryRef.current.push({
          timestamp: now,
          normalizedDisplacement: getNormalizedAnchorDisplacement(previousAnchor, anchor, interocularDistance),
        })
        motionHistoryRef.current = motionHistoryRef.current.filter((sample) => now - sample.timestamp <= 1000)
      }
      previousAnchorRef.current = anchor
      drawRegion(context, video, landmarks, FOREHEAD, '#55d6be')
      drawRegion(context, video, landmarks, LEFT_CHEEK, '#64a8ff')
      drawRegion(context, video, landmarks, RIGHT_CHEEK, '#64a8ff')

      const blendshapes = result.faceBlendshapes[0]?.categories
      if (blendshapes) {
        const leftBlink = blendshapes.find((category) => category.categoryName === 'eyeBlinkLeft')?.score ?? 0
        const rightBlink = blendshapes.find((category) => category.categoryName === 'eyeBlinkRight')?.score ?? 0
        const eyesClosed = Math.max(leftBlink, rightBlink) >= 0.55
        if (eyesClosed && !blinkClosedRef.current) {
          blinkClosedRef.current = true
          setBlinkCount((count) => count + 1)
        } else if (Math.max(leftBlink, rightBlink) <= 0.25) {
          blinkClosedRef.current = false
        }
      }

      if (scratchContext) {
        scratchContext.clearRect(0, 0, scratch.width, scratch.height)
        scratchContext.drawImage(video, 0, 0, scratch.width, scratch.height)
        const forehead = averageRegion(scratchContext, video, landmarks, FOREHEAD)
        const left = averageRegion(scratchContext, video, landmarks, LEFT_CHEEK)
        const right = averageRegion(scratchContext, video, landmarks, RIGHT_CHEEK)
        const validRegions = [forehead, left, right].filter((region) => region !== null)
        const averageLuminance = validRegions.length
          ? validRegions.reduce((sum, region) => sum + region.luminance, 0) / validRegions.length
          : null
        const lighting: LightingStatus = averageLuminance == null
          ? 'UNKNOWN'
          : averageLuminance < 75
            ? 'LOW_LIGHT'
            : averageLuminance > 235
              ? 'OVEREXPOSED'
              : 'OK'
        const motion: MotionStatus = detectExcessiveMotion(motionHistoryRef.current, now)
          ? 'EXCESSIVE_MOTION'
          : 'STABLE'
        const nextDiagnostics: Diagnostics = {
          facePresent: true,
          faceCentered,
          lighting,
          motion,
        }
        diagnosticsRef.current = nextDiagnostics
        if (now - lastDiagnosticUpdateRef.current >= 250) {
          setDiagnostics(nextDiagnostics)
          lastDiagnosticUpdateRef.current = now
        }

        const conditionsGood = faceCentered && lighting === 'OK' && motion === 'STABLE'
        if (conditionsGood) {
          if (!scanStartedRef.current) {
            scanStartedRef.current = true
            scanElapsedRef.current = 0
          }
          if (lastScanFrameRef.current) {
            scanElapsedRef.current = addActiveCaptureTime(
              scanElapsedRef.current,
              lastScanFrameRef.current,
              now,
            )
          }
          lastScanFrameRef.current = now
          setScanStatus('scanning')
          if (canFinishCapture(
            nextDiagnostics.facePresent,
            nextDiagnostics.faceCentered,
            nextDiagnostics.lighting,
            nextDiagnostics.motion,
            scanElapsedRef.current,
            SCAN_DURATION_SECONDS * 1000,
          )) {
            finishScan()
            return
          }
        } else {
          lastScanFrameRef.current = 0
          if (scanStartedRef.current) setScanStatus('starting')
        }

        if (conditionsGood && scanStartedRef.current && now - lastSampleRef.current >= 100 && (forehead || left || right)) {
          setRegions([
            { name: 'Forehead', color: '#55d6be', value: forehead ? (forehead.red + forehead.green + forehead.blue) / 3 : 0 },
            { name: 'Left cheek', color: '#64a8ff', value: left ? (left.red + left.green + left.blue) / 3 : 0 },
            { name: 'Right cheek', color: '#64a8ff', value: right ? (right.red + right.green + right.blue) / 3 : 0 },
          ])
          const averageChannels = (channel: keyof RgbChannels) =>
            validRegions.reduce((sum, region) => sum + region[channel], 0) / validRegions.length
          const sample: RgbSample = {
            timestamp: now,
            red: averageChannels('red'),
            green: averageChannels('green'),
            blue: averageChannels('blue'),
            regions: {
              Forehead: forehead,
              'Left cheek': left,
              'Right cheek': right,
            },
          }
          samplesRef.current.push(sample)
          lastSampleRef.current = now
        }
      }
    } else {
      setTrackingState('lost')
      smoothedLandmarksRef.current = null
      previousAnchorRef.current = null
      motionHistoryRef.current = []
      const nextDiagnostics: Diagnostics = {
        facePresent: false,
        faceCentered: false,
        lighting: 'UNKNOWN',
        motion: 'STABLE',
      }
      diagnosticsRef.current = nextDiagnostics
      setDiagnostics(nextDiagnostics)
      lastScanFrameRef.current = 0
      scanStartedRef.current = false
      scanElapsedRef.current = 0
      samplesRef.current = []
      lastSampleRef.current = 0
      setDuration(0)
      setRegions(EMPTY_REGIONS)
      setScanStatus('starting')
    }
    frameRef.current = requestAnimationFrame(processFrames)
  }

  const startCamera = async () => {
    setError('')
    setScanStatus('starting')
    setCameraState('requesting')
    setDuration(0)
    setFrameRate(0)
    setBlinkCount(0)
    setPulseEstimate(EMPTY_ESTIMATE)
    setRegions(EMPTY_REGIONS)
    setWaveform([])
    samplesRef.current = []
    frameTimesRef.current = []
    lastSampleRef.current = 0
    scanElapsedRef.current = 0
    lastScanFrameRef.current = 0
    lastUiUpdateRef.current = 0
    lastDiagnosticUpdateRef.current = 0
    smoothedLandmarksRef.current = null
    blinkClosedRef.current = false
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          deviceId: selectedDevice ? { exact: selectedDevice } : undefined,
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }

      const allDevices = await navigator.mediaDevices.enumerateDevices()
      setDevices(allDevices.filter((device) => device.kind === 'videoinput'))
      if (!landmarkerRef.current) {
        const vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/wasm')
        landmarkerRef.current = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        })
      }
      scanStartedRef.current = false
      setCameraState('active')
      setScanStatus('starting')
      processFrames()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Camera access failed.')
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      if (videoRef.current) videoRef.current.srcObject = null
      setCameraState('error')
      setScanStatus('ready')
    }
  }

  const signalStability = !diagnostics.facePresent
    ? 'Face missing'
    : !diagnostics.faceCentered
      ? 'Center your face'
      : diagnostics.lighting === 'LOW_LIGHT'
        ? 'Too dim'
        : diagnostics.lighting === 'OVEREXPOSED'
          ? 'Too bright'
          : diagnostics.motion === 'EXCESSIVE_MOTION'
            ? 'Unstable'
            : 'Stable'

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => setView('home')} aria-label="PulseProof home">
          <span className="brand-mark"><Activity size={18} /></span><span>PULSEPROOF</span>
        </button>
        <nav>
          <button className={view === 'analysis' ? 'active' : ''} onClick={() => setView('analysis')}>Live analysis</button>
          <button onClick={() => setView('home')}>Technology</button>
          <button onClick={() => setView('home')}>Privacy</button>
        </nav>
        <div className="system-status"><span /> System ready</div>
      </header>

      {view === 'home' ? (
        <main className="landing">
          <section className="hero-copy">
            <div className="eyebrow"><ShieldCheck size={15} /> PHYSIOLOGICAL LIVENESS SIGNAL</div>
            <h1>Your face reveals<br /><em>more than you think.</em></h1>
            <p className="hero-lede">PulseProof measures subtle color changes in facial video to provide an additional, transparent layer of physiological evidence.</p>
            <div className="hero-actions">
              <button className="primary-button" onClick={() => setView('analysis')}>Launch live analysis <ChevronRight size={18} /></button>
              <span><LockKeyhole size={14} /> Camera data stays in your browser</span>
            </div>
          </section>
          <section className="preview-panel" aria-label="PulseProof product preview">
            <div className="preview-grid">
              <div className="preview-camera">
                <div className="camera-silhouette"><div className="scan-head" /></div>
                <div className="region forehead" /><div className="region cheek-left" /><div className="region cheek-right" />
                <div className="preview-label"><CircleDot size={13} /> FACE TRACKING</div>
              </div>
              <div className="preview-metrics">
                <div className="metric-card"><span>FINAL BPM</span><strong>—</strong><small>After fixed capture</small></div>
                <div className="metric-card"><span>SIGNAL QUALITY</span><strong className="green">—</strong><small>Reported on completion</small></div>
              </div>
            </div>
            <div className="preview-wave"><span>rPPG SIGNAL / FOREHEAD</span><div className="wave-placeholder" /></div>
          </section>
          <section className="trust-strip">
            <div><span>01</span><strong>Facial tracking</strong><p>Locate stable skin regions in real time.</p></div>
            <div><span>02</span><strong>Optical sampling</strong><p>Measure subtle RGB variations across frames.</p></div>
            <div><span>03</span><strong>Evidence report</strong><p>Show quality and limitations, not fabricated certainty.</p></div>
          </section>
          <p className="limitation">PulseProof is an additional liveness signal, not a guaranteed deepfake detector or identity verification system.</p>
        </main>
      ) : (
        <main className="analysis-layout">
          {scanStatus === 'complete' && (
            <section className="report-summary panel">
              <div className="report-overline">FINAL EVIDENCE REPORT <span>·</span> 20-SECOND CAPTURE</div>
              <div className="report-main">
                <div className="report-copy">
                  <div className={`report-status ${pulseEstimate.quality}`}>
                    <i /> {pulseEstimate.quality === 'usable' ? 'SIGNAL DETECTED' : 'INCONCLUSIVE'}
                  </div>
                  <h1>{pulseEstimate.quality === 'usable' ? 'Physiological signal detected' : 'No reliable pulse estimate'}</h1>
                  <p>{pulseEstimate.quality === 'usable'
                    ? 'A pulse-like signal was measurable across multiple facial regions. This supports a physiological signal; it is not proof of authenticity or physical presence.'
                    : pulseEstimate.message}</p>
                  <div className="report-meta">
                    <span>LIVE CAMERA</span>
                    <span>{pulseEstimate.regions?.filter((region) => region.quality === 'usable').length ?? 0} RELIABLE REGIONS</span>
                    <span>{blinkCount} BLINK{blinkCount === 1 ? '' : 'S'} OBSERVED</span>
                  </div>
                </div>
                <div className="report-rate">
                  <span>FUSED PULSE RATE</span>
                  <strong>{pulseEstimate.bpm ?? '—'} <small>BPM</small></strong>
                  <p>{pulseEstimate.quality === 'usable'
                    ? pulseEstimate.message
                    : 'A final BPM is withheld when signal quality or regional agreement is insufficient.'}</p>
                </div>
              </div>
              <div className="report-stats">
                <div><span>ANALYZED WINDOW</span><strong>{duration.toFixed(1)} <small>s</small></strong><em>20 s fixed capture</em></div>
                <div><span>EFFECTIVE FRAME RATE</span><strong>{frameRate || '—'} <small>fps</small></strong><em>During capture</em></div>
                <div><span>PEAK PROMINENCE</span><strong>{pulseEstimate.prominenceDb != null ? `${pulseEstimate.prominenceDb.toFixed(1)}` : '—'} <small>dB</small></strong><em>Heuristic vs. spectrum background</em></div>
                <div><span>REGIONAL CONSENSUS</span><strong>{pulseEstimate.regions?.filter((region) => region.quality === 'usable').length ?? 0} / 3</strong><em>Usable regional signals</em></div>
              </div>
            </section>
          )}

          <section className="camera-panel panel">
            <div className="panel-header">
              <div><span className="panel-kicker">OPTICAL INPUT</span><h2>Live camera</h2></div>
              <div className="panel-actions">
                <button
                  className="voice-toggle"
                  onClick={() => {
                    if (voiceEnabled) cancel()
                    setVoiceEnabled((enabled) => !enabled)
                  }}
                  aria-pressed={voiceEnabled}
                  aria-label={`Voice Guidance: ${voiceEnabled ? 'On' : 'Off'}`}
                >
                  {voiceEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
                  Voice Guidance: {voiceEnabled ? 'On' : 'Off'}
                  {isSpeaking && <span className="speaking-dot" aria-hidden="true" />}
                </button>
                <span className={`status-pill ${cameraState === 'active' ? 'active' : ''}`}><span /> {cameraState === 'active' ? 'Camera active' : cameraState === 'requesting' ? 'Preparing scan' : scanStatus === 'complete' ? 'Capture complete' : 'Standby'}</span>
              </div>
            </div>
            <div className="guidance-banner" role="status" aria-live="polite">{guidancePrompt}</div>
            <div className="camera-viewport">
              <video ref={videoRef} muted playsInline />
              <canvas ref={canvasRef} className="tracking-canvas" />
              {cameraState !== 'active' && <div className="camera-empty"><Video size={34} /><strong>{cameraState === 'error' ? 'Camera unavailable' : cameraState === 'requesting' ? 'Preparing scan' : scanStatus === 'complete' ? '20-second capture complete' : 'Camera feed offline'}</strong><p>{error || (cameraState === 'requesting' ? 'Starting the camera and face tracker.' : scanStatus === 'complete' ? 'Your final report is ready below.' : 'Start the fixed-duration scan to enable optical analysis.')}</p></div>}
              {cameraState === 'active' && trackingState === 'lost' && <div className="tracking-alert">Face not detected</div>}
            </div>
            <div className="camera-controls">
              <select value={selectedDevice} onChange={(event) => setSelectedDevice(event.target.value)} disabled={cameraState === 'active'}>
                <option value="">Default camera</option>
                {devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
              </select>
              {cameraState === 'active'
                ? <button className="stop-button" onClick={stopCamera}><Pause size={16} /> Cancel scan</button>
                : <button className="primary-button" onClick={startCamera} disabled={cameraState === 'requesting'}><Play size={16} /> {cameraState === 'requesting' ? 'Preparing...' : scanStatus === 'complete' ? 'Start new scan' : 'Start 20-second scan'}</button>}
            </div>
            <div className="scan-progress">
              <div><span>FIXED CAPTURE WINDOW</span><strong>{scanStatus === 'scanning' ? `${Math.max(0, Math.ceil(SCAN_DURATION_SECONDS - duration))} s remaining` : scanStatus === 'complete' ? 'COMPLETE' : scanStatus === 'starting' ? 'PREPARING' : '20 s'}</strong></div>
              <div className="scan-progress-track"><i style={{ width: `${scanStatus === 'complete' ? 100 : Math.min(100, (duration / SCAN_DURATION_SECONDS) * 100)}%` }} /></div>
              <p className={`signal-stability ${signalStability === 'Stable' ? 'stable' : 'waiting'}`}>
                Signal stability: <strong>{signalStability}</strong>
                <span> · Face: {diagnostics.facePresent ? diagnostics.faceCentered ? 'centered' : 'reposition' : 'missing'}</span>
                <span> · Light: {diagnostics.lighting === 'OK' ? 'good' : diagnostics.lighting === 'UNKNOWN' ? 'checking' : diagnostics.lighting === 'LOW_LIGHT' ? 'too dim' : 'too bright'}</span>
                <span> · Motion: {diagnostics.motion === 'STABLE' ? 'stable' : 'too much'}</span>
              </p>
            </div>
          </section>

          <aside className="metrics-column">
            <section className="bpm-panel panel">
              <div className="bpm-heading"><span>FINAL BPM</span><span className={`estimate-tag ${pulseEstimate.quality}`}>{scanStatus === 'complete' ? pulseEstimate.quality === 'usable' ? 'SIGNAL FOUND' : 'INCONCLUSIVE' : scanStatus === 'scanning' ? 'SCANNING' : 'NOT STARTED'}</span></div>
              <div className="bpm-value">{scanStatus === 'complete' ? pulseEstimate.bpm ?? '—' : '—'} <small>BPM</small></div>
              <p>{scanStatus === 'complete' ? pulseEstimate.message : scanStatus === 'scanning' ? 'A single fixed-window estimate will be shown when capture finishes.' : 'Start a scan to collect a 20-second signal.'}</p>
            </section>
            <section className="quality-panel panel">
              <div className="quality-heading"><span>SIGNAL QUALITY</span><strong>{scanStatus === 'complete' ? pulseEstimate.quality === 'usable' ? 'USABLE' : 'WEAK' : scanStatus === 'scanning' ? 'COLLECTING' : 'WAITING'}</strong></div>
              <div className="quality-track"><span className={scanStatus === 'complete' ? pulseEstimate.quality === 'usable' ? 'usable' : 'weak' : scanStatus === 'scanning' ? 'partial' : ''} /></div>
              <div className="quality-legend"><span>Insufficient</span><span>Collecting</span><span>Usable</span></div>
            </section>
            <section className="wave-panel panel">
              <div className="panel-header compact"><div><span className="panel-kicker">{scanStatus === 'complete' ? 'FINAL EXTRACTION' : 'SIGNAL EXTRACTION'}</span><h2>Fused pulse waveform</h2></div><div className="wave-status"><span className="scale-label">RELATIVE AMPLITUDE · σ</span><span className="live-dot">{scanStatus === 'complete' ? 'FINAL' : scanStatus === 'scanning' ? 'CAPTURING' : 'WAITING'}</span></div></div>
              <div className="wave-chart">
                {waveform.length > 1 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={waveform} margin={{ top: 8, right: 4, bottom: 0, left: -28 }}>
                      <CartesianGrid stroke="#273126" strokeDasharray="3 3" /><XAxis dataKey="point" hide /><YAxis domain={[-3, 3]} hide />
                      <Area type="monotone" dataKey="value" stroke="#c7f36b" strokeWidth={2} fill="#c7f36b18" isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : <div className="chart-empty"><Activity size={20} /> {scanStatus === 'scanning' ? 'Waveform is analyzed at the end of the fixed capture' : 'Waiting for a completed scan'}</div>}
              </div>
            </section>
            <section className="regions-panel panel">
              <div className="panel-header compact"><div><span className="panel-kicker">REGIONAL CONSISTENCY</span><h2>Measurement regions</h2></div></div>
              {regions.map((region) => <div className="region-row" key={region.name}><span className="region-name"><i style={{ background: region.color }} /> {region.name}</span><span>{region.value ? `${Math.round(region.value)}` : '—'} <small>avg</small></span></div>)}
            </section>
          </aside>

          {scanStatus === 'complete' && (
            <section className="regional-report">
              <div className="regional-heading"><span>03</span><h2>REGIONAL MEASUREMENT</h2><i /><small>INDEPENDENT REGIONS</small></div>
              <div className="regional-grid">
                {(pulseEstimate.regions ?? []).map((region) => {
                  const color = region.name === 'Forehead' ? '#c7f36b' : region.name === 'Left cheek' ? '#7ddbd0' : '#f0bd62'
                  const chartData = formatWaveform(region.signal)
                  return (
                    <article className="regional-card panel" key={region.name}>
                      <div className="regional-card-heading"><h3>{region.name}</h3><span className={region.quality}>{region.quality === 'usable' ? 'RELIABLE' : region.quality === 'weak' ? 'LOW SIGNAL' : 'NO DATA'}</span></div>
                      <div className="regional-values">
                        <div><span>BPM</span><strong>{region.bpm ?? '—'}</strong></div>
                        <div><span>PEAK PROMINENCE</span><strong>{region.prominenceDb != null ? region.prominenceDb.toFixed(1) : '—'} <small>dB</small></strong></div>
                        <div><span>QUALITY</span><strong>{region.quality === 'usable' ? 'Usable' : 'Weak'}</strong></div>
                      </div>
                      <p>Regional POS pulse trace after 0.7–3.5 Hz bandpass filtering.</p>
                      <div className="regional-wave">
                        {chartData.length > 1 ? (
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={chartData} margin={{ top: 4, right: 2, bottom: 0, left: -30 }}>
                              <CartesianGrid stroke="#273126" strokeDasharray="3 3" /><XAxis dataKey="point" hide /><YAxis domain={[-3, 3]} hide />
                              <Area type="monotone" dataKey="value" stroke={color} strokeWidth={2} fill={`${color}18`} isAnimationActive={false} />
                            </AreaChart>
                          </ResponsiveContainer>
                        ) : <div className="chart-empty">Insufficient regional samples</div>}
                      </div>
                      <small className="regional-duration">20.0 S CAPTURE · INDEPENDENT REGION</small>
                    </article>
                  )
                })}
              </div>
            </section>
          )}

          <section className="status-bar">
            <div><span>Tracking</span><strong>{trackingState === 'tracking' ? 'Face locked' : trackingState === 'lost' ? 'Face lost' : 'Waiting'}</strong></div>
            <div><span>Capture</span><strong>{duration.toFixed(1)} / 20 s</strong></div>
            <div><span>Frame rate</span><strong>{frameRate ? `${frameRate} fps` : '—'}</strong></div>
            <div><span>Assessment</span><strong className={pulseEstimate.quality === 'usable' ? 'signal-found' : 'amber'}>{pulseEstimate.quality === 'usable' ? 'Signal detected' : 'Inconclusive'}</strong></div>
            <div><span>Blinks observed</span><strong>{blinkCount}</strong></div>
          </section>
        </main>
      )}
    </div>
  )
}

export default App
