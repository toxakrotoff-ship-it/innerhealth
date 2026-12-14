'use client'

import { useEffect, useRef, useState } from 'react'
import Button from '@/components/ui/button'

interface CameraProps {
  onCode: (value: string) => void
  onClose: () => void
}

export function UnfCamera({ onCode, onClose }: CameraProps) {
  const video = useRef<HTMLVideoElement>(null)
  const callback = useRef(onCode)
  const [error, setError] = useState('')
  useEffect(() => { callback.current = onCode }, [onCode])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let stream: MediaStream | undefined
    const player = video.current!
    function stop() {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach(track => track.stop())
      if (player.srcObject === stream) player.srcObject = null
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unavailable')
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      })
      if (stopped) return stop()
      player.srcObject = stream
      await player.play()
      const { DataMatrixReader, BinaryBitmap, HybridBinarizer, RGBLuminanceSource } = await import('@zxing/library')
      const reader = new DataMatrixReader()
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('canvas')
      function scan() {
        if (stopped) return
        const w = player.videoWidth, h = player.videoHeight
        const side = Math.min(w, h)
        if (side && player.readyState >= 2) {
          const size = Math.min(side, 768)
          canvas.width = canvas.height = size
          ctx!.drawImage(player, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size)
          const rgba = ctx!.getImageData(0, 0, size, size).data
          const source = new RGBLuminanceSource(new Int32Array(rgba.buffer), size, size)
          let value: string | undefined
          try {
            value = reader.decode(new BinaryBitmap(new HybridBinarizer(source))).getText()
          } catch {
            // A frame with no readable symbol is normal while the camera focuses.
          }
          if (value) {
            stop()
            callback.current(value)
            return
          }
        }
        timer = setTimeout(scan, 220)
      }
      scan()
    }

    start().catch(() => {
      if (stopped) return
      stop()
      setError('Камера недоступна. Проверьте разрешение камеры и HTTPS или используйте USB-сканер.')
    })
    return stop
  }, [])

  return <div className="space-y-2">
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> :
      <p className="text-sm">Поместите один Data Matrix в центр кадра. Видео остаётся на устройстве.</p>}
    <video ref={video} muted playsInline aria-label="Камера для Data Matrix"
      className={error ? 'hidden' : 'aspect-square w-full max-w-xs rounded-xl bg-black object-cover'} />
    <Button type="button" variant="secondary" size="sm" onClick={onClose}>Закрыть камеру</Button>
  </div>
}
