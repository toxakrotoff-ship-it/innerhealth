'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export const endpoint = '/api/packing'
export const inputClass = 'min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-teal-700 focus:outline-teal-700'
export const submitClass = 'min-h-11 rounded-xl bg-teal-800 px-4 py-2 font-medium text-white hover:bg-teal-900 disabled:opacity-50'
export const secondaryClass = 'min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50'
export type WorkAccess = { onDenied: () => void; alertError: () => void }

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось получить ответ. Обновите данные.'
}

export async function request<T>(url: string, onDenied: () => void, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin', cache: 'no-store', signal,
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (response.status === 401 || response.status === 403 || response.redirected) {
    onDenied()
    throw new Error('Доступ закрыт')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Не удалось получить ответ. Обновите данные.')
  return data as T
}

// A slow refresh must never restore the owner or version from before a write.
export function usePackingData<T>(url: string, onDenied: () => void) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const refresh = useRef<AbortController | null>(null)
  const writing = useRef(false)
  const reload = useCallback(async () => {
    if (writing.current || refresh.current) return
    const controller = new AbortController()
    refresh.current = controller
    try {
      const result = await request<T>(url, onDenied, undefined, controller.signal)
      if (!controller.signal.aborted) {
        setData(result)
        setError('')
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setData(null)
        setError(errorMessage(e))
      }
    } finally {
      if (refresh.current === controller) refresh.current = null
    }
  }, [url, onDenied])

  useEffect(() => {
    void reload()
    const resume = () => { if (!document.hidden) void reload() }
    const timer = window.setInterval(reload, 20000)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
      refresh.current?.abort()
      refresh.current = null
    }
  }, [reload])

  async function update(body: object) {
    if (writing.current) throw new Error('Дождитесь завершения предыдущего действия.')
    writing.current = true
    setSaving(true)
    refresh.current?.abort()
    refresh.current = null
    try {
      setData(await request<T>(url, onDenied, body))
      setError('')
    } finally {
      writing.current = false
      setSaving(false)
    }
  }

  return { data, error, reload, saving, update }
}
