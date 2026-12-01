import { Link, useParams } from 'react-router-dom'
import { AuthLayout } from '../components/AuthLayout'
import { GoogleButton } from '../components/GoogleButton'
import { Button } from '../components/ui/Button'
import { Divider } from '../components/ui/Divider'
import { FormError } from '../components/ui/FormError'
import { Input } from '../components/ui/Input'
import { acceptInvite } from '../features/auth/actions'
import { useAuthForm } from '../features/auth/useAuthForm'
import { useInvite, type InvitePreview } from '../features/invites/useInvite'
import { capitalize, initials, relativeDays } from '../lib/format'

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
  const role = capitalize(invite.role)

  return (
    <AuthLayout
      title={`Join ${invite.org.name}`}
      logo={initials(invite.org.name).charAt(0)}
      subtitle={
        <>
          {invite.invitedBy.name} invited you to join as <strong className="font-semibold text-fg">{role}</strong>.
        </>
      }
      footer={`This invite expires ${relativeDays(invite.expiresAt)}.`}
    >
      <AcceptForm token={token} invite={invite} />
    </AuthLayout>
  )
}

function AcceptForm({ token, invite }: { token: string; invite: InvitePreview }) {
  const { state, action, pending, formRef, onGoogleCredential } = useAuthForm(acceptInvite(token))
  const { values, fieldErrors } = state

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-4">
      <FormError message={state.formError} />
      <Input label="Email" value={invite.email} readOnly />
      {!invite.hasAccount && (
        <Input
          label="Your name"
          name="name"
          autoComplete="name"
          required
          maxLength={80}
          defaultValue={values.name}
          error={fieldErrors.name}
        />
      )}
      <Input
        label={invite.hasAccount ? 'Your password' : 'Set a password'}
        name="password"
        type="password"
        autoComplete={invite.hasAccount ? 'current-password' : 'new-password'}
        required
        minLength={invite.hasAccount ? undefined : 8}
        maxLength={128}
        hint={invite.hasAccount ? 'You already have an OpsDesk account. Use its password.' : 'At least 8 characters.'}
        error={fieldErrors.password}
      />
      <Button type="submit" disabled={pending}>
        {pending ? 'Joining…' : 'Accept and join'}
      </Button>
      <Divider label="or" />
      <GoogleButton text="continue_with" onCredential={onGoogleCredential} />
    </form>
  )
}
