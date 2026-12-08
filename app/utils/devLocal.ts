/** `true` solo en `nuxt dev` contra un Supabase local (127.0.0.1/localhost). */
export function isLocalSupabaseDev(supabaseUrl: string | undefined) {
  if (!import.meta.dev || !supabaseUrl) return false
  try {
    const { hostname } = new URL(supabaseUrl)
    return hostname === '127.0.0.1' || hostname === 'localhost'
  } catch {
    return false
  }
}
