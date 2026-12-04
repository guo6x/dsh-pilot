import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Cdp, Pilot, PilotPool, gcStaleProfiles } from '../src/index.js'
import { browserCandidates, findBrowserPath } from '../src/browser.js'

// These are contract/unit tests. Real browser and real Cordis loading are
// exercised separately; passing this file does not prove a host installation.
test('plugin uses Cordis apply(ctx, config), including a custom browser path', async () => {
  const tools = new Map()
  const disposers = []
  const ctx = {
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } },
    effect(setup) { const dispose = setup(); if (dispose) disposers.push(dispose) },
  }
  const navigate = Pilot.prototype.navigate
  try {
    Pilot.prototype.navigate = async function () {
      return { headed: this.headed, width: this.windowWidth, height: this.windowHeight, edgePath: this.edgePath }
    }
    apply(ctx, { headed: true, windowWidth: 1280, windowHeight: 720, edgePath: process.execPath })
    const options = await tools.get('pilot_open').execute({ url: 'http://127.0.0.1/' }, {})
    assert.deepEqual(options, { headed: true, width: 1280, height: 720, edgePath: process.execPath })
    assert.equal(tools.size, 17, 'documented tool count must match the registration')
  } finally {
    Pilot.prototype.navigate = navigate
    for (const dispose of disposers.reverse()) await dispose()
  }
})

test('a failed browser lookup never leaves launch permanently starting', async () => {
  const pilot = new Pilot()
  let lookups = 0
  pilot.findEdge = () => { throw new Error('lookup failure ' + ++lookups) }
  try {
    await assert.rejects(pilot.ensure(), /lookup failure 1/)
    assert.notEqual(pilot.status, 'starting')
    await assert.rejects(pilot.ensure(), /lookup failure 2/)
  } finally {
    await pilot.dispose()
  }
})

test('delayed removal cannot erase the replacement profile reference', async () => {
  const old = await mkdtemp(join(tmpdir(), 'pilot-unit-old-'))
  const replacement = await mkdtemp(join(tmpdir(), 'pilot-unit-new-'))
  const pilot = new Pilot()
  try {
    pilot.profileDir = old
    const removal = pilot.releaseProfile()
    pilot.profileDir = replacement
    await removal
    assert.equal(pilot.profileDir, replacement)
  } finally {
    await pilot.dispose()
    await rm(old, { recursive: true, force: true })
    await rm(replacement, { recursive: true, force: true })
  }
})

test('the age sweep protects a profile owned by another live host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pilot-'))
  try {
    await writeFile(join(dir, '.dsh-pilot-owner.json'), JSON.stringify({ version: 1, ownerPid: process.pid, browserPid: process.pid }))
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await utimes(dir, old, old)
    await gcStaleProfiles()
    assert.equal(existsSync(dir), true, 'a one-hour-old directory is not proof of an abandoned browser')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the age sweep leaves unmarked legacy profiles and unrelated data alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pilot-'))
  try {
    await writeFile(join(dir, 'keep.txt'), 'ownership is unknown')
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await utimes(dir, old, old)
    await gcStaleProfiles()
    assert.equal(existsSync(dir), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Windows Chrome-only installs and local-user installs are discoverable', () => {
  const candidates = browserCandidates('win32', { LOCALAPPDATA: 'C:/Users/example/AppData/Local' })
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  assert.ok(candidates.includes(chrome))
  assert.ok(candidates.some(path => path.replaceAll(String.fromCharCode(92), '/').includes('AppData/Local/Google/Chrome/Application/chrome.exe')))
  assert.equal(findBrowserPath({ platform: 'win32', env: {}, exists: path => path === chrome }), chrome)
  assert.throws(() => findBrowserPath({ edgePath: 'not-an-absolute-path', exists: () => true }), /existing absolute path/)
})

test('invalid initial window sizes use safe defaults', () => {
  for (const value of [0, -1, 1.5, Infinity, NaN, '1920', 999999]) {
    const pilot = new Pilot({ windowWidth: value, windowHeight: value })
    assert.equal(pilot.windowWidth, 1440)
    assert.equal(pilot.windowHeight, 900)
  }
})

test('simultaneous ensure calls share a single in-flight launch', async () => {
  const pilot = new Pilot()
  let starts = 0
  pilot.startBrowser = async () => {
    starts++
    await new Promise(resolve => setTimeout(resolve, 15))
    pilot.status = 'ready'
    pilot.cdp = { close() {} }
  }
  try {
    await Promise.all([pilot.ensure(), pilot.ensure(), pilot.ensure()])
    assert.equal(starts, 1)
    assert.equal(pilot.startTask, null)
  } finally { await pilot.dispose() }
})

test('pool shutdown waits for a browser already evicted from its map', async () => {
  const pool = new PilotPool()
  for (let i = 0; i < 8; i++) pool.for('session-' + i)
  const victim = pool.pilots.get('session-0')
  victim.lastUsedAt = 0
  let disposed = false
  victim.dispose = async () => {
    await new Promise(resolve => setTimeout(resolve, 30))
    disposed = true
  }
  pool.for('session-8')
  await pool.disposeAll()
  assert.equal(disposed, true, 'eviction must not become detached background cleanup')
})


test('navigation subscribes before issuing the command, so a fast load is not lost', async () => {
  const pilot = new Pilot()
  const order = []
  pilot.ensure = async () => {}
  pilot.readTitle = async () => 'local fixture'
  pilot.captureShot = async () => {}
  pilot.snapshot = async () => ({ url: pilot.url })
  pilot.cdp = {
    once() { order.push('subscribe'); return Promise.resolve() },
    async call() { order.push('navigate'); return {} },
    close() {},
  }
  try {
    await pilot.navigate('http://127.0.0.1/')
    assert.ok(order.indexOf('subscribe') < order.indexOf('navigate'))
    pilot.cdp.call = async () => ({ errorText: 'net::ERR_NAME_NOT_RESOLVED' })
    await assert.rejects(pilot.navigate('http://unresolvable.invalid/'), /ERR_NAME_NOT_RESOLVED/)
  } finally { await pilot.dispose() }
})


function fakeCdp() {
  const cdp = Object.create(Cdp.prototype)
  Object.assign(cdp, { pending: new Map(), events: new Map(), waiters: new Set(), closed: false, ready: Promise.resolve(), nextId: 1, ws: { send() {}, close() {} } })
  return cdp
}

test('CDP close immediately rejects pending commands and event waits', async () => {
  const cdp = fakeCdp()
  const event = assert.rejects(cdp.once('Page.loadEventFired', 10000), /connection closed/)
  const command = assert.rejects(cdp.call('Runtime.evaluate'), /connection closed/)
  await Promise.resolve()
  cdp.close()
  await Promise.all([event, command])
  assert.equal(cdp.pending.size, 0)
  assert.equal(cdp.events.size, 0)
  assert.equal(cdp.waiters.size, 0)
})

test('aborting a navigation wait releases its event listener and timer', async () => {
  const cdp = fakeCdp()
  const controller = new AbortController()
  const event = assert.rejects(cdp.once('Page.loadEventFired', 10000, controller.signal), /aborted/)
  controller.abort()
  await event
  assert.equal(cdp.events.size, 0)
  assert.equal(cdp.waiters.size, 0)
  cdp.close()
})



test('a failed stop stays reachable and is retried by the next disposeAll', async () => {
  const pool = new PilotPool()
  const pilot = new Pilot()
  let attempts = 0
  pilot.stop = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('browser process did not stop')
    return { stopped: true, profileRemoved: true }
  }
  pool.pilots.set('s1', pilot)
  await assert.rejects(pool.disposeAll(), /could not be stopped/)
  assert.equal(pool.pilots.size, 0)
  assert.equal(pool.retired.size, 1, 'the failed pilot must stay reachable for a retry')
  assert.equal(attempts, 1)
  const second = await pool.disposeAll()
  assert.equal(second.cleaned, 1)
  assert.equal(second.cleanupPending, false)
  assert.equal(attempts, 2)
  assert.equal(pool.retired.size, 0)
})

test('disposeAll reports a pending profile removal instead of claiming full cleanup', async () => {
  const pool = new PilotPool()
  const pilot = new Pilot()
  pilot.stop = async () => ({ stopped: true, profileRemoved: false })
  pool.pilots.set('s1', pilot)
  const result = await pool.disposeAll()
  assert.equal(result.cleaned, 0, 'a kept profile is not a finished cleaning job')
  assert.equal(result.cleanupPending, true, 'a kept profile is pending cleanup, not a finished job')
  assert.equal(result.retained, 1, 'the same pilot stays reachable for the retry')
})

test('a full pool refuses a new session instead of killing a busy browser', () => {
  const pool = new PilotPool()
  for (let i = 0; i < 8; i++) {
    const pilot = pool.for('busy-' + i)
    pilot.activeOps = 1
    pilot.child = { pid: 4242 }
    pilot.dispose = async () => ({ stopped: true, profileRemoved: true })
  }
  assert.throws(() => pool.for('late'), /all 8 browser sessions are busy/)
  assert.equal(pool.pilots.size, 8)
  assert.equal(pool.retired.size, 0, 'a busy browser is never retired')
})

test('eviction takes an idle session and leaves a busy one running', () => {
  const pool = new PilotPool()
  for (let i = 0; i < 8; i++) {
    const pilot = pool.for('s' + i)
    pilot.dispose = async () => ({ stopped: true, profileRemoved: true })
  }
  const busy = pool.pilots.get('s0')
  busy.activeOps = 1
  busy.child = { pid: 4242 }
  busy.lastUsedAt = 1
  const idle = pool.pilots.get('s1')
  idle.child = { pid: 4243 }
  idle.lastUsedAt = 2
  pool.for('s8')
  assert.equal(pool.pilots.has('s0'), true, 'the busy session survives')
  assert.equal(pool.pilots.has('s1'), false, 'the idle session is evicted')
})

test('a disposed pilot never relaunches while stop() stays restartable', async () => {
  const pilot = new Pilot()
  pilot.stop = async () => ({ stopped: true, profileRemoved: true })
  await pilot.dispose()
  assert.equal(pilot.disposed, true)
  await assert.rejects(pilot.ensure(), /disposed/)

  const restarted = new Pilot()
  restarted.stop = async () => ({ stopped: true, profileRemoved: true })
  let launches = 0
  restarted.startBrowser = async () => {
    launches += 1
    restarted.status = 'ready'
    restarted.cdp = { close() {}, closed: false }
  }
  await restarted.stop()
  await restarted.ensure()
  assert.equal(launches, 1, 'pilot_close keeps the session restorable')
  assert.equal(restarted.disposed, false)
  await restarted.dispose()
})

test('newTab refuses a DevTools URL outside its own loopback port', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/ABCDEF' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const pilot = new Pilot()
  try {
    await assert.rejects(pilot.newTab(server.address().port, 'about:blank'), /outside its own loopback DevTools port/)
    server.removeAllListeners('request')
    server.on('request', (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:' + server.address().port + '/devtools/page/ABCDEF' }))
    })
    const tab = await pilot.newTab(server.address().port, 'about:blank')
    assert.equal(tab.id, 'page')
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

test('pool failures are recorded per pilot instead of accumulating', async () => {
  const pool = new PilotPool()
  const pilot = new Pilot()
  pilot.stop = async () => { throw new Error('browser process did not stop') }
  pool.pilots.set('s1', pilot)
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(pool.disposeAll(), /could not be stopped/)
  assert.equal(pool.failures.size, 1, 'one entry per failing pilot, not one per attempt')
  assert.equal(pool.retired.size, 1)
})

test('stale sweep preserves a recorded live browser even when its host is gone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pilot-'))
  try {
    await writeFile(join(dir, '.dsh-pilot-owner.json'), JSON.stringify({ version: 1, ownerPid: 2147483647, browserPid: process.pid }))
    const old = new Date(Date.now() - 26 * 60 * 60 * 1000)
    await utimes(dir, old, old)
    await gcStaleProfiles()
    assert.equal(existsSync(dir), true)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a pending profile removal stays retryable until the directory is actually gone', async () => {
  const pool = new PilotPool()
  const pilot = new Pilot()
  let disposeCalls = 0
  pilot.dispose = async () => {
    disposeCalls += 1
    return { stopped: true, profileRemoved: disposeCalls > 2 }
  }
  pool.pilots.set('s1', pilot)
  const first = await pool.disposeAll()
  assert.deepEqual({ ...first }, { cleaned: 0, cleanupPending: true, retained: 1 })
  assert.equal(disposeCalls, 1)
  const second = await pool.disposeAll()
  assert.deepEqual({ ...second }, { cleaned: 0, cleanupPending: true, retained: 1 })
  assert.equal(disposeCalls, 2)
  const third = await pool.disposeAll()
  assert.deepEqual({ ...third }, { cleaned: 1, cleanupPending: false, retained: 0 })
  assert.equal(disposeCalls, 3)
  assert.equal(pool.retired.size, 0)
  assert.equal(pool.failures.size, 0)
})
test('a stuck profile blocks the next launch instead of being overwritten', async () => {
  const old = await mkdtemp(join(tmpdir(), 'pilot-stuck-profile-'))
  const pilot = new Pilot()
  pilot.profileDir = old
  pilot.findEdge = () => process.execPath
  pilot.releaseProfile = async () => false
  try {
    await assert.rejects(pilot.ensure(), /refusing to start another browser/)
    assert.equal(pilot.profileDir, old, 'the old profile path must stay reachable for the retry')
    assert.notEqual(pilot.status, 'starting')
    await assert.rejects(pilot.ensure(), /refusing to start another browser/)
    assert.equal(pilot.profileDir, old)
  } finally {
    await pilot.stop().catch(() => {})
    await rm(old, { recursive: true, force: true })
  }
})
