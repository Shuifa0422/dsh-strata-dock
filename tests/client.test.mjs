import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The client half is a browser module: it talks to the DSH module loader and
// receives React from it. This harness supplies just enough of both to evaluate
// the file and render the component tree as plain objects.
const source = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

const ENGINE = 'qwen3.8-flash-next-gyro-gyro-s'
const key = (provider, model) => `${provider}\u0000${model}`

const view = {
  base: 'http://127.0.0.1:8080',
  model: `${ENGINE}.strata`,
  backend: 'hip',
  arch: 'qwen3exp',
  drafting: 'mtp',
  state: 'reading',
  health: { level: 'busy', label: '预填充' },
  queue: { queued: 0, running: 1, parallel: 2, busySlots: 1 },
  rates: { decode: 77.3, prefill: 1180.4, ttftMs: 545, progress: 0.42, generated: 0, elapsedS: 3.1 },
  cache: { reuse: 0.958, lifetime: 0.955, reusedTokens: 148000, promptTokens: 155000, maxContext: 98304 },
  spec: { accept: 3.86, offered: 12000, accepted: 9050 },
  gpu: { index: 0, name: 'AMD Radeon AI PRO R9700', util: 97, memUsed: 41e9, memTotal: 102.6e9, temp: 53, power: 502, powerLimit: 520, count: 1 },
  host: { cpu: 14, ramUsed: 21.4e9, ramTotal: 33.5e9 },
  badge: { level: 'warn', label: '带宽受限' },
  at: Date.now(),
}

const activeBody = { ok: true, active: true, reason: 'matched', provider: 'strata', model: ENGINE, engines: [view] }
const cloudBody = { ok: true, active: false, reason: 'no-match', provider: 'workbuddy-global', model: 'deepseek-v4.1-flash', engines: [] }
const offlineBody = { ok: true, active: false, reason: 'offline', provider: 'strata', model: ENGINE, engines: [] }

let captured = null
const appended = []
globalThis.window = { __ModuleLoader__: { load(entry) { captured = entry } } }
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, style: {} }),
  head: { append(node) { appended.push(node) } },
}

const element = (type, props, keyName) => ({ type, props: props ?? {}, key: keyName })
const require = (name) => {
  if (name === 'react') return React
  if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'Fragment' }
  throw new Error(`unexpected require(${name})`)
}

// `React` is rebuilt per mount so the state a component reads is the state this
// test wants: the first useState call is the snapshot `{key, body}`, the second
// is the expanded flag. Any further state (there is none today) gets its initial.
let React = null
function makeReact({ body, expanded = false }) {
  let index = 0
  return {
    useState(initial) {
      index += 1
      if (index === 1) return [{ key: body === null ? '' : key('strata', ENGINE), body }, () => {}]
      if (index === 2) return [expanded, () => {}]
      return [initial, () => {}]
    },
    useEffect() { return undefined },
  }
}

// Evaluate the browser module source in this scope.
React = makeReact({ body: null })
new Function('window', 'document', 'require', source)(globalThis.window, globalThis.document, require)

assert.equal(captured.id, 'dsh-strata-dock')
assert.equal(typeof captured.factory, 'function')
const module = captured.factory(require)
assert.deepEqual(module.inject, ['slots'])
assert.equal(typeof module.apply, 'function')

// Formatting helpers the bar depends on.
assert.equal(module.share(0.958), '96%')
assert.equal(module.share(null), '—')
assert.equal(module.bytes(102.6e9), '95.55G')
assert.equal(module.bytes(148000), '0M')
assert.equal(module.bytes(2.2e12), '2.00T')
assert.equal(module.latency(545), '545ms')
assert.equal(module.latency(1451), '1.45s')
// The bar shows the model, not the engine's file name.
assert.equal(module.modelName(view), ENGINE)
assert.equal(module.modelName({ model: 'Qwen4-35B-A3B-Balanced.strata' }), 'Qwen4-35B-A3B-Balanced')
assert.equal(module.modelName({ model: null, state: 'unloaded' }), '未加载模型')
// The card is named by the driver, shortened: never by the engine's probe index,
// which on a Ryzen desktop points at the integrated Radeon.
assert.equal(module.cardName('AMD Radeon RX 6800'), 'RX 6800')
assert.equal(module.cardName('AMD Radeon(TM) Graphics'), 'Graphics')
assert.equal(module.cardName('AMD Radeon AI PRO R9700'), 'AI PRO R9700')
assert.equal(module.cardName('NVIDIA GeForce RTX 4090'), 'RTX 4090')
assert.equal(module.cardName(null), null)

// Reading the session's selection: `next` wins, `lastUsed` is the fallback, and
// an absent or provider-less selection means "not a local engine".
assert.deepEqual(module.chosenSelection({ lastUsed: null, next: { provider: 'strata', model: ENGINE } }), { provider: 'strata', model: ENGINE })
assert.deepEqual(module.chosenSelection({ lastUsed: { provider: 'strata', model: ENGINE }, next: null }), { provider: 'strata', model: ENGINE })
assert.deepEqual(module.chosenSelection({ lastUsed: { provider: 'strata', model: 'a' }, next: { provider: 'strata', model: 'b' } }), { provider: 'strata', model: 'b' })
assert.equal(module.chosenSelection(undefined), null)
assert.equal(module.chosenSelection(null), null)
assert.equal(module.chosenSelection({ lastUsed: null, next: null }), null)
assert.equal(module.chosenSelection({ lastUsed: { provider: '', model: 'x' }, next: null }), null)

// Slot registration.
const registered = []
const ctx = {
  slots: {
    inject(slot, run) { assert.equal(slot, 'conversation.composer.dock'); run() },
    register(entry, component) { registered.push({ entry, component }) },
  },
}
module.apply(ctx)
assert.equal(registered.length, 1)
assert.equal(registered[0].entry.id, 'dsh-strata-dock')
assert.equal(registered[0].entry.order, 18)
assert.equal(appended.length, 1)
assert.ok(String(appended[0].textContent).includes('.dsdock-row'))
assert.equal(appended[0].dataset.pluginCss, 'dsh-strata-dock/styles')

// Render the registered component with a mock snapshot and collect its text.
// `skipPanel` keeps the assertion on the always-visible rows only: the detail
// panel is part of the same section but only shown while expanded.
function text(node, out = [], skipPanel = false) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const item of node) text(item, out, skipPanel); return out }
  if (typeof node !== 'object') return out
  if (skipPanel && String(node.props?.className ?? '').includes('dsdock-panel')) return out
  // Function components are not rendered by the harness; call them directly so
  // the assertions see the same tree the browser would.
  if (typeof node.type === 'function') { text(node.type(node.props), out, skipPanel); return out }
  if (node.props && 'children' in node.props) text(node.props.children, out, skipPanel)
  return out
}

// Mount the component with a given projection value and snapshot body.
function mount({ projection, body, expanded = false }) {
  React = makeReact({ body, expanded })
  const mod = captured.factory(require)
  const regs = []
  mod.apply({ slots: { inject(slot, run) { run() }, register(entry, component) { regs.push({ entry, component }) } } })
  const props = projection === undefined ? {} : { useProjection: () => projection }
  return text(regs[0].component(props), [], !expanded).join('|')
}

const onStrata = { lastUsed: null, next: { provider: 'strata', model: ENGINE } }
const onCloud = { lastUsed: null, next: { provider: 'workbuddy-global', model: 'deepseek-v4.1-flash' } }

// The bar draws only for a session that selected the engine's model.
const line = mount({ projection: onStrata, body: activeBody })
for (const expected of ['CPU', '14%', '内存', '64%', 'AI PRO R9700 SM', '97%', '显存', '38.18G/95.55G', '502/520W', '53℃', '带宽受限']) {
  assert.ok(line.includes(expected), `host row is missing ${expected}: ${line}`)
}
for (const expected of ['预填充 42%', '解码', '77t/s', 'TTFT', '545ms', '预填', '1180t/s', '投机', '3.86']) {
  assert.ok(line.includes(expected), `engine row is missing ${expected}: ${line}`)
}
// The bar never repeats what DSH's own stats row already shows: the model name,
// the queue and the prompt-cache reuse all stay out of it.
for (const unwanted of [ENGINE, '队列', '复用', 'GPU0']) {
  assert.ok(!line.includes(unwanted), `bar should not print ${unwanted}: ${line}`)
}
// TTFT and the prefill rate are two separate read-outs, each with its own label.
assert.ok(/TTFT/.test(line) && /预填/.test(line), `TTFT and 预填 must be separate: ${line}`)
// The bar itself must not name a host or a port; that belongs in the panel.
assert.ok(!line.includes('127.0.0.1'), `bar should not print the base URL: ${line}`)
assert.ok(!line.includes('8080'), `bar should not print the port: ${line}`)

// The regression this gate exists for: the engine is running, but the session
// runs on a cloud model. The dock must leave the composer exactly as stock —
// no row, no placeholder, no explanation.
for (const [label, projection] of [['cloud model', onCloud], ['no projection', undefined], ['no selection', { lastUsed: null, next: null }]]) {
  const rendered = mount({ projection, body: activeBody })
  assert.equal(rendered, '', `a session on ${label} must render nothing: ${rendered}`)
}

// An engine that is down, or a host that answers `active:false`, is equally silent.
assert.equal(mount({ projection: onStrata, body: offlineBody }), '')
assert.equal(mount({ projection: onStrata, body: cloudBody }), '')
// So is a fresh mount that has not heard from the host yet.
assert.equal(mount({ projection: onStrata, body: null }), '')

// An expanded panel does show the server and the full readouts.
const panelText = mount({ projection: onStrata, body: activeBody, expanded: true })
for (const expected of ['http://127.0.0.1:8080', '上下文上限', '98304', '首字延迟', '545ms', '投机接受长度', '提示词复用(本会话)', 'AMD Radeon AI PRO R9700']) {
  assert.ok(panelText.includes(expected), `panel is missing ${expected}: ${panelText}`)
}

console.log('client tests passed')
