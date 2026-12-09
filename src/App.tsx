import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import AdminTrip from './pages/AdminTrip'
import ExpenseFormRoute from './pages/ExpenseForm'
import ExpenseList from './pages/ExpenseList'
import Home from './pages/Home'
import Join from './pages/Join'
import Settle from './pages/Settle'
import TripLayout from './pages/TripLayout'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/join" element={<Join />} />
        <Route path="/admin/t/:tripId" element={<AdminTrip />} />
        <Route path="/t/:tripId" element={<TripLayout />}>
          <Route index element={<ExpenseList />} />
          <Route path="new" element={<ExpenseFormRoute />} />
          <Route path="e/:expenseId" element={<ExpenseFormRoute />} />
          <Route path="settle" element={<Settle />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
