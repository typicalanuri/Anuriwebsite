/**
 * Backend integration points.
 *
 * Waitlist signups go to Netlify Forms. Netlify registers forms by scanning the
 * built HTML, so index.html holds a hidden copy of this form. Its name and field
 * names must match the ones sent here.
 */
const WAITLIST_FORM = 'waitlist'

/** `botField` is the honeypot: people leave it empty, and Netlify discards entries that fill it. */
export async function subscribeToWaitlist(email: string, botField = ''): Promise<{ ok: boolean }> {
  if (import.meta.env.DEV) {
    // Netlify Forms only exists on a deployed site, so local signups are simulated.
    console.info('[anuri] local dev: waitlist signup simulated, not saved')
    return { ok: true }
  }
  try {
    const res = await fetch('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'form-name': WAITLIST_FORM, email, 'bot-field': botField }).toString(),
    })
    return { ok: res.ok }
  } catch {
    return { ok: false }
  }
}
