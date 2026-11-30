import { Link, useParams } from 'react-router-dom'
import { AuthLayout } from '../components/AuthLayout'
import { Input } from '../components/ui/Input'
import { useInvite } from '../features/invites/useInvite'

const signInFooter = (
  <>
    Already have an account? <Link to="/signin">Sign in</Link>
  </>
)

export function AcceptInvite() {
  const { token = '' } = useParams()
  const state = useInvite(token)

  if (state.status === 'loading') return null

  if (state.status === 'error') {
    return state.notFound ? (
      <AuthLayout
        title="This invite is no longer valid"
        subtitle="It has expired or was already used. Ask the person who invited you to send a new one."
        footer={signInFooter}
      />
    ) : (
      <AuthLayout
        title="Something went wrong"
        subtitle="We couldn't load this invite. Refresh the page to try again."
        footer={signInFooter}
      />
    )
  }

  const { invite } = state
  const role = invite.role[0].toUpperCase() + invite.role.slice(1)

  return (
    <AuthLayout
      title={`Join ${invite.org.name}`}
      subtitle={
        <>
          {invite.invitedBy.name} invited you to join as <strong className="font-semibold text-fg">{role}</strong>.
        </>
      }
      footer={`This invite expires on ${new Date(invite.expiresAt).toLocaleDateString()}.`}
    >
      <Input label="Email" value={invite.email} readOnly />
    </AuthLayout>
  )
}
