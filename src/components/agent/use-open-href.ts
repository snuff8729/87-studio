import { useNavigate, useRouter } from '@tanstack/react-router'

/** Navigate to an app route or `?imageDetail=<id>` on the current route. */
export function useOpenHref() {
  const navigate = useNavigate()
  const router = useRouter()
  return (href: string) => {
    if (href.startsWith('?')) {
      const id = new URLSearchParams(href).get('imageDetail')
      if (!id) return
      const loc = router.state.location
      const params = new URLSearchParams(loc.searchStr)
      params.set('imageDetail', id)
      void navigate({ href: `${loc.pathname}?${params.toString()}` })
      return
    }
    void navigate({ href })
  }
}
