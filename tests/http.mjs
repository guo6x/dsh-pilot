import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { apply } from '../src/index.js'

test('cockpit HTTP boundary rejects cross-site and rebound requests before actions', async t => {
  let route
  const disposers = []
  const ctx = {
    webServer: { register(value) { route = value; return () => {} } },
    effect(setup) { const dispose = setup(); if (dispose) disposers.push(dispose) },
  }
  apply(ctx)
  const server = createServer((req, res) => route.handler(req, res))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'http://127.0.0.1:' + port
  const send = (headers = {}, method = 'GET', path = '/dsh-pilot/state', body = '') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method, path, headers }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
  try {
    await t.test('same-origin browser can inspect state without cache retention', async () => {
      const res = await send({ Origin: origin, 'Sec-Fetch-Site': 'same-origin' })
      assert.equal(res.status, 200)
      assert.equal(res.headers['cache-control'], 'no-store')
    })
    await t.test('local command-line clients without browser headers still work', async () => {
      assert.equal((await send()).status, 200)
    })
    await t.test('cross-origin JSON action is refused', async () => {
      const res = await send({ Origin: 'https://evil.example', 'Content-Type': 'application/json' }, 'POST', '/dsh-pilot/select-session', '{"session":"latest"}')
      assert.equal(res.status, 403)
    })
    await t.test('simple text/plain browser POST cannot bypass preflight protection', async () => {
      const res = await send({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'text/plain' }, 'POST', '/dsh-pilot/select-session', '{"session":"latest"}')
      assert.equal(res.status, 403)
    })
    await t.test('cross-site image/navigation reads are refused even without Origin', async () => {
      assert.equal((await send({ 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    })
    await t.test('same-site is not mistaken for same-origin', async () => {
      assert.equal((await send({ 'Sec-Fetch-Site': 'same-site' })).status, 403)
    })
    await t.test('null and malformed origins are refused', async () => {
      assert.equal((await send({ Origin: 'null' })).status, 403)
      assert.equal((await send({ Origin: origin + '/not-an-origin' })).status, 403)
    })
    await t.test('non-local Host is refused even with a matching attacker Origin', async () => {
      assert.equal((await send({ Host: 'evil.example:' + port, Origin: 'http://evil.example:' + port })).status, 403)
    })
    await t.test('wrong-port and credential-bearing Hosts are refused', async () => {
      assert.equal((await send({ Host: '127.0.0.1:1' })).status, 403)
      assert.equal((await send({ Host: 'user@127.0.0.1:' + port })).status, 403)
    })
    await t.test('same-origin JSON action is allowed', async () => {
      const res = await send({ Origin: origin, 'Content-Type': 'application/json' }, 'POST', '/dsh-pilot/select-session', '{"session":"latest"}')
      assert.equal(res.status, 200)
    })
    await t.test('non-JSON actions and malformed JSON have explicit client errors', async () => {
      const nonJson = await send({ Origin: origin, 'Content-Type': 'text/plain' }, 'POST', '/dsh-pilot/select-session', '{"session":"latest"}')
      assert.equal(nonJson.status, 415)
      const badJson = await send({ Origin: origin, 'Content-Type': 'application/json' }, 'POST', '/dsh-pilot/select-session', '{')
      assert.equal(badJson.status, 400)
    })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    for (const dispose of disposers.reverse()) await dispose()
  }
})
