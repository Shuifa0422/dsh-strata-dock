import assert from 'node:assert/strict'
import { condense, health, normalize } from '../lib/index.js'

const metrics = {
  engine: { model: 'qwen3.8-flash-next-gyro-gyro-s', max_context: 98304, images: false, gen: 12 },
  live: {
    state: 'reading', queued: 0, phase: 'reading', prompt_tokens: 14615, prompt_read: 6200,
    prompt_total: 14800, generated: 0, max_tokens: 4096, elapsed_s: 3.1, tok_s: 41.2,
    tok_s_mean: 38.9, prefill_tok_s_mean: 1180.4, reused: 14000, tok_s_window_s: 4,
    parallel: 2, running: 1, waiting: 0,
    slots: [{ slot: 0, state: 'reading', prompt_tokens: 14615, prompt_read: 6200, generated: 0 }, { slot: 1, state: 'idle' }],
  },
  requests: [{
    id: 'req-1', time: 1796470241, duration_s: 12.4, finish: 'stop', prompt_tokens: 14615, reused: 14000,
    output_tokens: 918, first_engine_token_s: 0.545, prompt_total: 14800, prompt_read: 6200,
    prompt_ms: 545, decode_ms: 8600, decode_tok_s: 106.7, hit_rate: 0.96,
    drafts_offered: 640, drafts_accepted: 483,
  }],
  conversation_cache: { enabled: true, requests: 12, requests_reused: 9, reused_tokens: 148000, prompt_tokens: 155000 },
  totals: { requests: 31, prompt_tokens: 402000, reused: 380000, output_tokens: 21100, drafts_offered: 12000, drafts_accepted: 9050 },
  hardware: {
    cpu: 14, ram_used: 21.4e9, ram_total: 33.5e9,
    gpus: [{ index: 0, name: 'AMD Radeon AI PRO R9700', util: 97, mem_used: 97.7e9, mem_total: 102.6e9, temp: 53, power: 502, power_limit: 520 }],
    gpu_pcie_bottleneck: { card: 'GPU0', gen: 4, gen_max: 5, width: 8, width_max: 16 },
  },
  time: 1796470255,
}

const view = condense('http://127.0.0.1:8080', metrics)
assert.equal(view.model, 'qwen3.8-flash-next-gyro-gyro-s')
assert.equal(view.state, 'reading')
assert.deepEqual(view.health, { level: 'busy', label: '预填充' })
assert.equal(view.queue.queued, 0)
assert.equal(view.queue.running, 1)
assert.equal(view.queue.parallel, 2)
assert.equal(view.queue.busySlots, 1)
assert.equal(view.rates.ttftMs, 3100)
assert.equal(view.rates.ttftLive, true)
assert.equal(view.rates.prefill, 1180.4)
assert.equal(view.rates.decode, 41.2)
assert.ok(Math.abs(view.rates.progress - 6200 / 14800) < 1e-9)
assert.equal(view.cache.reuse, 14000 / 14615)
assert.equal(view.cache.maxContext, 98304)
assert.ok(Math.abs(view.spec.accept - (1 + 9050 / 12000)) < 1e-9)
assert.equal(view.gpu.util, 97)
assert.equal(view.gpu.memUsed, 97.7e9)
assert.equal(view.gpu.powerLimit, 520)
assert.equal(view.host.cpu, 14)
// 95% VRAM is the normal state here, not a bottleneck: no badge for it anymore.
assert.equal(view.badge, null)

// Idle engine with no requests: no invented numbers, health ok.
const idle = condense('http://127.0.0.1:8081', {
  engine: { model: 'm', max_context: 8192 },
  live: { state: 'idle', queued: 0, running: 0 },
  requests: [],
  totals: {},
  hardware: { cpu: 3, ram_used: 1e9, ram_total: 2e9 },
})
assert.deepEqual(idle.health, { level: 'ok', label: '空闲' })
assert.equal(idle.rates.ttftMs, null)
assert.equal(idle.rates.decode, null)
assert.equal(idle.spec.accept, null)
assert.equal(idle.gpu, null)
assert.equal(idle.badge, null)

// Unloaded model and a flat hardware snapshot (no gpus[] array).
const unloaded = condense('http://127.0.0.1:8082', {
  engine: { model: 'm', max_context: 8192 },
  live: { state: 'unloaded' },
  requests: [],
  totals: { drafts_offered: 0, drafts_accepted: 0 },
  hardware: { gpu_util: 0, gpu_mem_used: 1e9, gpu_mem_total: 4e9, gpu_temp: 91, gpu_power: 40 },
})
assert.deepEqual(unloaded.health, { level: 'offline', label: '未加载' })
assert.equal(unloaded.gpu.util, 0)
assert.equal(unloaded.gpu.memTotal, 4e9)

// VRAM pressure no longer badges; the PCIe lane hint now shows.
const pressure = condense('http://127.0.0.1:8083', {
  engine: { model: 'm' },
  live: { state: 'generating', queued: 2, running: 1 },
  hardware: {
    gpus: [{ index: 0, util: 99, mem_used: 95e9, mem_total: 100e9, temp: 60, power: 300 }],
    gpu_pcie_bottleneck: { width: 4, width_max: 16 },
  },
})
assert.deepEqual(pressure.badge, { level: 'warn', label: '带宽受限' })
assert.deepEqual(pressure.health, { level: 'warn', label: '排队' })

// hardware() rejects nonsense input instead of throwing.
assert.deepEqual(health(undefined, undefined), { level: 'offline', label: '未知' })

// A Ryzen box reports the integrated Radeon as device 0 while the model sits on
// the discrete card: the bar must pick the card that is actually working, and it
// must label it by name, never by the engine's probe index.
const telemetry = {
  devices: [
    { index: 0, name: 'AMD Radeon(TM) Graphics', util: 0, mem_used: 0.5e9, mem_total: 1e9, temp: 30, power: 4 },
    { index: 1, name: 'AMD Radeon RX 6800', util: 96, mem_used: 15.5e9, mem_total: 16e9, temp: 61, power: 180 },
  ],
  rates: { answer_tok_s: 62.5, prefill_tok_s: null },
  hardware_static: { gpu_name: 'AMD Radeon RX 6800' },
}
const integrated = condense('http://127.0.0.1:8085',
  {
    engine: { model: 'Qwen4-35B-A3B-Balanced.strata', max_context: 131072 },
    live: { state: 'generating', queued: 0, running: 1, tok_s: 0 },
    requests: [],
    totals: {},
    hardware: { gpu_util: 96, gpu_mem_used: 15.5e9, gpu_mem_total: 16e9, gpu_temp: 61, gpu_power: 180, cpu: 10, ram_used: 24e9, ram_total: 34e9 },
  },
  telemetry,
)
assert.equal(integrated.gpu.name, 'AMD Radeon RX 6800')
assert.equal(integrated.gpu.util, 96)
assert.equal(integrated.gpu.memUsed, 15.5e9)
assert.equal(integrated.gpu.count, 2)
assert.equal(integrated.gpu.index, undefined)
// A live tok_s of 0 means "nothing is decoding", not "the engine is slow": the
// bar keeps the engine's own rate window instead of blinking to 0t/s.
assert.equal(integrated.rates.decode, 62.5)

// Without a telemetry payload the flat snapshot still labels the card by name.
const flatName = condense('http://127.0.0.1:8086',
  {
    engine: { model: 'm' },
    live: { state: 'idle' },
    hardware: { gpu_util: 0, gpu_mem_used: 1e9, gpu_mem_total: 4e9 },
    hardware_static: { gpu_name: 'AMD Radeon RX 7900 XTX' },
  },
  null,
)
assert.equal(flatName.gpu.name, 'AMD Radeon RX 7900 XTX')
assert.equal(flatName.gpu.count, null)

// normalize keeps defaults, trims trailing slashes, drops empty entries.
const config = normalize({ servers: ['http://127.0.0.1:8080/', '  ', 'http://127.0.0.1:9000'], apiKey: 'k', timeoutMs: 500 })
assert.deepEqual(config.servers, ['http://127.0.0.1:8080', 'http://127.0.0.1:9000'])
assert.equal(config.apiKey, 'k')
assert.equal(config.timeoutMs, 500)
assert.equal(config.minIntervalMs, 600)
assert.equal(config.routePrefix, '/api/strata-dock')

console.log('host tests passed')
