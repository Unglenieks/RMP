// RMP: may this user create (or duplicate) a trip? RMP restricts that to admins (rmp bootstrap). TREK's own
// check allows anything not configured, and the permission list is loaded before login and not reloaded after,
// so a crew chief was offered New trip and Duplicate until a page reload (then got a 403). Unknown = no here.
import { useAuthStore } from '../store/authStore'
import { usePermissionsStore } from '../store/permissionsStore'

export function useRmpCanCreateTrip(): boolean {
  const user = useAuthStore((s) => s.user)
  const level = usePermissionsStore((s) => s.permissions?.trip_create)
  if (!user) return false
  if (user.role === 'admin') return true
  return level === 'everybody'
}
