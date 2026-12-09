import { BrowserRouter, Route, Routes } from 'react-router-dom'
import CreateTrip from './pages/CreateTrip'
import ExpenseFormRoute from './pages/ExpenseForm'
import ExpenseList from './pages/ExpenseList'
import Settle from './pages/Settle'
import TripLayout from './pages/TripLayout'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CreateTrip />} />
        <Route path="/t/:tripId" element={<TripLayout />}>
          <Route index element={<ExpenseList />} />
          <Route path="new" element={<ExpenseFormRoute />} />
          <Route path="e/:expenseId" element={<ExpenseFormRoute />} />
          <Route path="settle" element={<Settle />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
