import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import type { Expense, Trip } from './lib/types'

export function useTripData(tripId: string) {
  const [trip, setTrip] = useState<Trip | null | undefined>(undefined)
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let alive = true
    Promise.all([api.getTrip(tripId), api.listExpenses(tripId)]).then(([t, es]) => {
      if (!alive) return
      setTrip(t)
      setExpenses(es)
    })
    return () => {
      alive = false
    }
  }, [tripId, version])

  const reload = useCallback(() => setVersion((v) => v + 1), [])
  return { trip, expenses, reload, setTrip }
}

const meKey = (tripId: string) => `trip-split:me:${tripId}`

export function useMe(tripId: string) {
  const [me, setMeState] = useState<string | null>(() => localStorage.getItem(meKey(tripId)))
  const setMe = useCallback(
    (id: string | null) => {
      if (id) localStorage.setItem(meKey(tripId), id)
      else localStorage.removeItem(meKey(tripId))
      setMeState(id)
    },
    [tripId],
  )
  return [me, setMe] as const
}
