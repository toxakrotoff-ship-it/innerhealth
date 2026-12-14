import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BarcodeFormat, DataMatrixWriter } from '@zxing/library'
import { UnfCamera } from './unf-camera'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('decodes a synthetic Data Matrix with the real decoder and stops the stream', async () => {
  const code = '0104006381333931215ABCxyz123456\x1d93ABCD'
  const matrix = new DataMatrixWriter().encode(code, BarcodeFormat.DATA_MATRIX, 0, 0)
  const data = new Uint8ClampedArray(256 * 256 * 4).fill(255)
  for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
    const offset = ((y + 28) * 256 + x + 28) * 4
    if (matrix.get(Math.floor(x * matrix.getWidth() / 200), Math.floor(y * matrix.getHeight() / 200))) {
      data.fill(0, offset, offset + 3)
    }
  }
  const stop = vi.fn()
  const onCode = vi.fn()
  const mediaDevices = { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) }
  vi.stubGlobal('navigator', { mediaDevices })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4)
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(256)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(256)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), getImageData: () => ({ data }),
  } as unknown as CanvasRenderingContext2D)
  render(<UnfCamera onCode={onCode} onClose={vi.fn()} />)
  await waitFor(() => expect(onCode).toHaveBeenCalledWith(code))
  expect(onCode).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalledTimes(1)
})

it('releases the camera if permission arrives after closing', async () => {
  const stop = vi.fn()
  let resolve!: (stream: unknown) => void
  const promise = new Promise(done => { resolve = done })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => promise } })
  const view = render(<UnfCamera onCode={vi.fn()} onClose={vi.fn()} />)
  view.unmount()
  resolve({ getTracks: () => [{ stop }] })
  await waitFor(() => expect(stop).toHaveBeenCalledOnce())
})
