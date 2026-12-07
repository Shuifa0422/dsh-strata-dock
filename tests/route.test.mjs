import assert from 'node:assert/strict'
import http from 'node:http'
import { apply } from '../lib/index.js'

// A miniature Strata: one answer on /metrics, mirroring the shape server.py:5446 returns.
const payload = {
  engine: { model: 'qwen3.8-flash-next-gyro-gyro-s', max_context: 98304, images: false },
  live: {
    state: 'generating', queued: 1, phase: 'generating', prompt_tokens: 14615, prompt_read: 14615,
    prompt_total: 14800, generated: 402, max_tokens: 4096, elapsed_s: 5.2, tok_s: 77.3,
    tok_s_mean: 74.1, prefill_tok_s_mean: 1180.4, reused: 14000, parallel: 2, running: 1,
    slots: [{ slot: 0, state: 'generating', prompt_tokens: 14615, generated: 402 }, { slot: 1, state: 'idle' }],
  },
  requests: [{ id: 'req-1', first_engine_token_s: 0.545, decode_tok_s: 76.5, prompt_tokens: 14615, output_tokens: 918 }],
  conversation_cache: { enabled: true, reused_tokens: 148000, prompt_tokens: 155000 },
  totals: { requests: 31, drafts_offered: 12000, drafts_accepted: 9050 },
  hardware: {
    cpu: 14, ram_used: 21.4e9, ram_total: 33.5e9,
    gpus: [{ index: 0, name: 'AMD Radeon AI PRO R9700', util: 97, mem_used: 41e9, mem_total: 102.6e9, temp: 53, power: 502, power_limit: 520 }],
    gpu_pcie_bottleneck: { width: 8, width_max: 16 },
  },
}

let hits = 0
const server = http.createServer((req, res) => {
  hits += 1
  if (req.url !== '/metrics') {
    res.statusCode = 404
    res.end('no')
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(payload))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

let handler = null
const ctx = {
  effect(run) {
    const stop = run()
    return () => { stop?.() }
  },
  webServer: {
    register(entry) {
      assert.equal(entry.kind, 'exact')
      assert.equal(entry.path, '/api/strata-dock/state')
      handler = entry.handler
      return () => { handler = null }
    },
  },
}

// An explicit server list pins the scan to this mock; the provider map points the
// `strata` route at it so the session-selection gate can be exercised end to end.
apply(ctx, { servers: [base], providers: { strata: base }, timeoutMs: 900, minIntervalMs: 0 })
assert.notEqual(handler, null)

function call(method = 'GET', url = '/api/strata-dock/state') {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      end(text) { resolve({ status: this.statusCode, headers: this.headers, body: JSON.parse(text) }) },
    }
    Promise.resolve(handler({ method, url }, res)).catch(reject)
  })
}

const ENGINE = 'qwen3.8-flash-next-gyro-gyro-s'
const ON_STRATA = `/api/strata-dock/state?provider=strata&model=${ENGINE}`

const denied = await call('POST')
assert.equal(denied.status, 405)
assert.equal(denied.body.ok, false)

const first = await call('GET', ON_STRATA)
assert.equal(first.status, 200)
assert.equal(first.headers['content-type'], 'application/json; charset=utf-8')
assert.equal(first.body.ok, true)
assert.equal(first.body.active, true)
assert.equal(first.body.reason, 'matched')
assert.equal(first.body.engines.length, 1)
const view = first.body.engines[0]
assert.equal(view.offline, undefined)
assert.equal(view.model, ENGINE)
assert.equal(view.state, 'generating')
assert.deepEqual(view.health, { level: 'warn', label: '排队' })
assert.equal(view.rates.ttftMs, 545)
assert.equal(view.rates.decode, 77.3)
assert.equal(view.rates.prefill, 1180.4)
assert.ok(Math.abs(view.cache.reuse - 14000 / 14615) < 1e-9)
assert.ok(Math.abs(view.spec.accept - (1 + 9050 / 12000)) < 1e-9)
assert.equal(view.gpu.util, 97)
assert.deepEqual(view.badge, { level: 'warn', label: '带宽受限' })
assert.equal(view.host.cpu, 14)

// minIntervalMs=0 means every call goes back to the engine.
const before = hits
await call('GET', ON_STRATA)
assert.ok(hits > before, 'a zero interval must refetch')

// The regression this gate exists for: the engine is up and answering, but the
// session is on a cloud provider. Nothing may be reported, so the bar draws
// nothing at all.
const cloud = await call('GET', '/api/strata-dock/state?provider=workbuddy-global&model=deepseek-v4.1-flash')
assert.equal(cloud.status, 200)
assert.equal(cloud.body.ok, true)
assert.equal(cloud.body.active, false)
assert.equal(cloud.body.reason, 'no-match')
assert.deepEqual(cloud.body.engines, [])
assert.equal(cloud.body.provider, 'workbuddy-global')

// A mapped route whose engine is serving different weights is equally silent:
// a re-pointed port must not print another model's numbers.
const mismatch = await call('GET', '/api/strata-dock/state?provider=strata&model=deepseek-v4.1-flash')
assert.equal(mismatch.body.active, false)
assert.equal(mismatch.body.reason, 'model-mismatch')
assert.deepEqual(mismatch.body.engines, [])

// No selection at all: the dock has nothing to speak for.
const unset = await call('GET')
assert.equal(unset.body.active, false)
assert.equal(unset.body.reason, 'no-selection')
assert.deepEqual(unset.body.engines, [])

// The engine goes away: no live engine is reported and nothing is replayed, so
// the bar disappears instead of showing the last numbers forever.
server.close()
await new Promise(resolve => setTimeout(resolve, 30))
const gone = await call('GET', `/api/strata-dock/state?fresh=1&provider=strata&model=${ENGINE}`)
assert.equal(gone.status, 200)
assert.equal(gone.body.ok, true)
assert.equal(gone.body.active, false)
assert.equal(gone.body.reason, 'offline')
assert.deepEqual(gone.body.engines, [])

console.log('route tests passed')
