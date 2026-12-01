import { Navigate, Route, Routes } from 'react-router-dom'
import { StaffLayout } from './components/StaffLayout'
import { AcceptInvite } from './pages/AcceptInvite'
import { CreateOrg } from './pages/CreateOrg'
import { Members } from './pages/Members'
import { Settings } from './pages/Settings'
import { SignIn } from './pages/SignIn'
import { Tickets } from './pages/Tickets'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/tickets" replace />} />
      <Route path="/signin" element={<SignIn />} />
      <Route path="/signup" element={<CreateOrg />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route element={<StaffLayout />}>
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/members" element={<Members />} />
        <Route path="/settings" element={<Settings />} />
      </Route>
    </Routes>
  )
}
