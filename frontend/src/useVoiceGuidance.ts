import { useCallback, useEffect, useRef, useState } from 'react'

const SPEECH_COOLDOWN_MS = 6000
const SPEECH_DEBOUNCE_MS = 350

export function useVoiceGuidance(enabled: boolean) {
  const [isSpeaking, setIsSpeaking] = useState(false)
  const debounceRef = useRef<number>(0)
  const lastSpokenAtRef = useRef(0)
  const pendingMessageRef = useRef('')

  const cancel = useCallback(() => {
    window.clearTimeout(debounceRef.current)
    pendingMessageRef.current = ''
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    setIsSpeaking(false)
  }, [])

  const speak = useCallback((message: string) => {
    if (!enabled || !('speechSynthesis' in window)) return
    if (pendingMessageRef.current === message) return
    window.clearTimeout(debounceRef.current)
    pendingMessageRef.current = message
    debounceRef.current = window.setTimeout(() => {
      const synthesis = window.speechSynthesis
      const now = performance.now()
      pendingMessageRef.current = ''
      if (synthesis.speaking || now - lastSpokenAtRef.current < SPEECH_COOLDOWN_MS) return
      const utterance = new SpeechSynthesisUtterance(message)
      utterance.rate = 0.95
      utterance.pitch = 1
      utterance.volume = 1
      utterance.onstart = () => setIsSpeaking(true)
      utterance.onend = () => setIsSpeaking(false)
      utterance.onerror = () => setIsSpeaking(false)
      lastSpokenAtRef.current = now
      synthesis.speak(utterance)
    }, SPEECH_DEBOUNCE_MS)
  }, [enabled])

  useEffect(() => () => cancel(), [cancel])

  return { speak, cancel, isSpeaking }
}
