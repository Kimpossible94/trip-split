import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import ExpenseFormRoute from './pages/ExpenseForm'
import ExpenseList from './pages/ExpenseList'
import Home from './pages/Home'
import Join from './pages/Join'
import Manage from './pages/Manage'
import Settle, { SettleArchive } from './pages/Settle'
import TripLayout from './pages/TripLayout'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/join" element={<Join />} />
        <Route path="/t/:tripId" element={<TripLayout />}>
          <Route index element={<ExpenseList />} />
          <Route path="new" element={<ExpenseFormRoute />} />
          <Route path="e/:expenseId" element={<ExpenseFormRoute />} />
          <Route path="settle" element={<Settle />} />
          <Route path="settle/archive/:archiveId" element={<SettleArchive />} />
          <Route path="manage" element={<Manage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
