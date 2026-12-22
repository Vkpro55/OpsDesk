import { signOut } from '../features/auth/actions'
import { useSession } from '../features/auth/session'
import { Button } from './ui/Button'

export function SignOutButton({ className }: { className?: string }) {
  const { setSession } = useSession()
  return (
    <Button variant="ghost" className={className} onClick={() => signOut().then(() => setSession(null))}>
      Sign out
    </Button>
  )
}
