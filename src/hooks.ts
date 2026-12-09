import { useCallback, useEffect, useState } from 'react'
import { ApiError, api, type Session } from './api'
import type { Expense, Trip } from './lib/types'

/** 비동기 로드 + 다시 불러오기. 401이면 unauthorized */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>(undefined)
  const [error, setError] = useState<ApiError | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let alive = true
    load()
      .then((d) => {
        if (!alive) return
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setError(e instanceof ApiError ? e : new ApiError(0, String(e)))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version])

  const reload = useCallback(() => setVersion((v) => v + 1), [])
  return { data, error, reload, setData }
}

export function useSession() {
  return useLoad<Session>(() => api.session(), [])
}

export interface TripData {
  session: Session
  trip: Trip
  expenses: Expense[]
}

export function useTripData(tripId: string) {
  return useLoad<TripData>(async () => {
    const [session, trip, expenses] = await Promise.all([api.session(), api.getTrip(tripId), api.listExpenses(tripId)])
    return { session, trip, expenses }
  }, [tripId])
}

export function isIosSafariBrowser(): boolean {
  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1)
  return ios && !isStandalone()
}

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    matchMedia('(display-mode: standalone)').matches
  )
}
