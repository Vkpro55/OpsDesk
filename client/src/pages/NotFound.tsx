import { Link } from 'react-router-dom'
import { AuthLayout } from '../components/AuthLayout'

export function NotFound() {
  return (
    <AuthLayout
      title="Page not found"
      subtitle="This address doesn't exist in OpsDesk. Check the link, or start from the home page."
      footer={<Link to="/">Go to OpsDesk</Link>}
    />
  )
}
