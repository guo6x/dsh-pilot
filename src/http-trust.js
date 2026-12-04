const LOOPBACKS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Cockpit routes are outside DSH's /api token fence. Loopback IP alone does not
 * stop a hostile website from sending simple requests to a local service.
 * This is a browser-origin/Host fence, not authentication against local code.
 */
export function requestRejection(req) {
  const deny = error => ({ status: 403, error })
  if (!LOOPBACKS.has(req.socket?.remoteAddress)) return deny('loopback only')
  const host = req.headers?.host
  if (typeof host !== 'string' || host !== host.trim() || /[\s,@/\\?#]/.test(host)) return deny('invalid local Host')
  const protocol = req.socket?.encrypted ? 'https:' : 'http:'
  let authority
  try { authority = new URL(protocol + '//' + host) } catch { return deny('invalid local Host') }
  if (!LOCAL_HOSTS.has(authority.hostname) || authority.username || authority.password) return deny('local Host required')
  const port = Number(authority.port || (protocol === 'https:' ? 443 : 80))
  if (req.socket?.localPort !== undefined && port !== req.socket.localPort) return deny('Host port does not match the local listener')
  const site = req.headers?.['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return deny('same-origin browser request required')
  const origin = req.headers?.origin
  if (origin !== undefined) {
    if (typeof origin !== 'string') return deny('invalid Origin')
    let source
    try { source = new URL(origin) } catch { return deny('invalid Origin') }
    if (origin !== source.origin || source.origin !== authority.origin) return deny('Origin must match the local Host')
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const type = req.headers?.['content-type']
    if (typeof type !== 'string' || type.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return { status: 415, error: 'application/json required' }
    }
  }
  return null
}
