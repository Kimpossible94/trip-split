import { useOutletContext } from 'react-router-dom'
import type { Expense, Trip } from '../lib/types'

export interface TripCtx {
  trip: Trip
  expenses: Expense[]
  me: string
  setMe: (id: string | null) => void
  reload: () => void
  setTrip: (t: Trip) => void
}

export const useTrip = () => useOutletContext<TripCtx>()
