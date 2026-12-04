import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/** Browser detection is platform-specific; no browser download is required. */
export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') return [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean)
  if (platform === 'darwin') return [
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}

export function findBrowserPath({ edgePath = null, platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (edgePath !== null) {
    if (typeof edgePath !== 'string' || !isAbsolute(edgePath) || !exists(edgePath)) {
      throw new Error('pilot: configured browser executable must be an existing absolute path: ' + edgePath)
    }
    return edgePath
  }
  const found = browserCandidates(platform, env).find(path => exists(path))
  if (found === undefined) throw new Error('pilot: no Edge/Chrome executable found; install one or set DSH_PILOT_BROWSER / config.edgePath to its absolute path')
  return found
}
