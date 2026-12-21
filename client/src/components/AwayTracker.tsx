import { useAwayTracker } from '../features/presence/usePresence'

// Renders nothing; reports away/active for the signed-in user. Mount it only
// behind sign-in, so the socket is never opened without a token.
export function AwayTracker() {
  useAwayTracker()
  return null
}
