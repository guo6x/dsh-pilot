import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Pilot } from '../lib/index.js'

test('password inputs remain usable without echoing their values to cockpit metadata', async t => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>Privacy fixture</title><label for="secret">Password</label><input id="secret" name="secret" type="password"><p>Only a test credential.</p>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const pilot = new Pilot()
  const marker = 'pilot-private-fixture-value'
  try {
    await pilot.navigate('http://127.0.0.1:' + server.address().port)
    await pilot.type('#secret', marker)
    await t.test('typing still reaches the actual input', async () => {
      const value = await pilot.evalJs('document.querySelector("#secret").value')
      assert.equal(value.value, marker)
    })
    await t.test('the cockpit action log does not retain typed values', () => {
      assert.ok(!JSON.stringify(pilot.log).includes(marker))
    })
    const snapshot = await pilot.snapshot()
    const input = snapshot.elements.find(el => el.type === 'password')
    await t.test('normal snapshots label the control without its password value', () => {
      assert.ok(input)
      assert.ok(!JSON.stringify(snapshot).includes(marker))
    })
    await t.test('clicking by snapshot ref does not echo a password value', async () => {
      const clicked = await pilot.click(input.ref)
      assert.ok(clicked.ok)
      assert.ok(!JSON.stringify(clicked).includes(marker))
    })
    await t.test('clicking by selector does not echo a password value', async () => {
      const clicked = await pilot.click('#secret')
      assert.ok(clicked.ok)
      assert.ok(!JSON.stringify(clicked).includes(marker))
    })
  } finally {
    await pilot.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})
