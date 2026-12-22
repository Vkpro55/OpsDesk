import { Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { PortalLayout } from './components/PortalLayout'
import { StaffLayout } from './components/StaffLayout'
import { AcceptInvite } from './pages/AcceptInvite'
import { CreateOrg } from './pages/CreateOrg'
import { CustomerTicket } from './pages/CustomerTicket'
import { useSession } from './features/auth/session'
import { Jobs } from './pages/Jobs'
import { Members } from './pages/Members'
import { MyTickets } from './pages/MyTickets'
import { NewTicket } from './pages/NewTicket'
import { NotFound } from './pages/NotFound'
import { Settings } from './pages/Settings'
import { SignIn } from './pages/SignIn'
import { Sla } from './pages/Sla'
import { Analytics } from './pages/Analytics'
import { TicketDetail } from './pages/TicketDetail'
import { Tickets } from './pages/Tickets'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/tickets" replace />} />
      <Route element={<GuestOnly />}>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<CreateOrg />} />
      </Route>
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route element={<StaffLayout />}>
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/tickets/:id" element={<TicketDetail />} />
        <Route path="/members" element={<Members />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/jobs" element={<Jobs />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/sla" element={<Sla />} />
      </Route>
      <Route element={<PortalLayout />}>
        <Route path="/portal" element={<MyTickets />} />
        <Route path="/portal/new" element={<NewTicket />} />
        <Route path="/portal/tickets/:id" element={<CustomerTicket />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

function GuestOnly() {
  const { session } = useSession()
  return session ? <Navigate to="/" replace /> : <Outlet />
}
