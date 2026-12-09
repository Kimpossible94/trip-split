import { useOutletContext } from 'react-router-dom'
import type { Session } from '../api'
import type { Expense, Trip } from '../lib/types'

export interface TripCtx {
  trip: Trip
  expenses: Expense[]
  session: Session
  /** 이 여행방의 멤버로 들어왔으면 내 멤버 ID, 관리자로만 보고 있으면 null */
  me: string | null
  reload: () => void
}

export const useTrip = () => useOutletContext<TripCtx>()
