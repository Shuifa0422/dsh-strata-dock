// dsh-strata-dock — host half.
// Probes the local Strata engines' `/metrics` JSON (same-origin proxy, because the
// browser cannot call the engine across ports without CORS) and hands the
// composer dock one compact snapshot. No prompts, messages, tool arguments or
// keys are read or stored: only counters, timings and hardware readings.
//
// The route only answers for the model the session actually selected: the client
// sends the session's `provider`/`model`, and this half maps that provider to the
// engine port that serves it. A session on any other provider gets `active:false`
// and the dock draws nothing — a running engine is not a reason to appear.

const PORT_FIRST = 8080
const PORT_LAST = 8090

// Provider route -> the local engine that serves it. These are the ports the
// shipped profile declares for `llm-pi-ai`; a route the user re-points in the
// Models page is the one case this map cannot see, which is why a mapped port
// still has to agree with the engine's own model id before anything is shown.
// A route that is absent from this map is treated as not local at all, so a
// cloud session never causes a probe.
const DEFAULT_PROVIDERS = {
  strata: 'http://127.0.0.1:8080',
  'strata-vision': 'http://127.0.0.1:8081',
  'strata-inkling': 'http://127.0.0.1:8082',
  'strata-gyro-m': 'http://127.0.0.1:8083',
  'bonsai-96k': 'http://127.0.0.1:8085',
  'bonsai-128k': 'http://127.0.0.1:8086',
  qwen4: 'http://127.0.0.1:8090',
}

// Opt a route into the port sweep instead of a fixed address, for an engine whose
// port moves. The engine's own model id still has to agree with the selection.
const AUTO = 'auto'

const DEFAULTS = {
  servers: [],
  ports: [],
  providers: {},
  apiKey: '',
  timeoutMs: 900,
  // The bar polls fast while the engine works and slowly while it idles, so the
  // cache only needs to absorb duplicate readers inside one tick.
  minIntervalMs: 600,
  rescanMs: 30000,
  maxEngines: 2,
  routePrefix: '/api/strata-dock',
}

let CONFIG = { ...DEFAULTS, providers: { ...DEFAULT_PROVIDERS } }
const cache = { at: 0, value: null, inflight: null, key: null }
// Per-server memory of the wait observed while the prompt pass was still
// running: once tokens flow the prefill time is no longer directly measurable.
const memory = new Map()
const knownLive = new Set()
let nextFullScanAt = 0

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function ratio(part, whole) {
  const a = num(part)
  const b = num(whole)
  return a === null || b === null || b <= 0 ? null : a / b
}

function trimBase(base) {
  return String(base).replace(/\/+$/, '')
}

// The engine names its file `Qwen4-35B-A3B-Balanced.strata` while the provider
// route names the model `Qwen4-35B-A3B`; the container suffix is the only part
// that may differ, so it is stripped before any comparison.
function modelStem(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  return value.trim().replace(/\.(strata|gguf|safetensors)$/i, '').toLowerCase()
}

/**
 * Whether an engine's reported model can be the one the session selected.
 * Deliberately lenient: `Qwen4-35B-A3B` and `Qwen4-35B-A3B-Balanced` are the
 * same weights under two names, so one containing the other counts as a match.
 * @param engineModel - model id the engine reports on `/metrics`.
 * @param sessionModel - model id the session's provider route uses.
 * @returns whether the two describe the same weights.
 */
function sameModel(engineModel, sessionModel) {
  const left = modelStem(engineModel)
  const right = modelStem(sessionModel)
  if (left === null || right === null) return false
  return left === right || left.startsWith(right) || right.startsWith(left)
}

/**
 * Resolve the session's selection to the engine that serves it.
 * `auto` is the one value that means "I do not know the port": it falls back to
 * the configured `servers` list, then to the local port sweep. Anything else is
 * an exact address, and a route with no entry is not local at all.
 * @param config - normalized plugin configuration.
 * @param target - the session's provider route and model id.
 * @returns the mapped base URL, whether to sweep, and the selected model.
 */
function resolveTarget(config, target) {
  const mapped = config.providers?.[target.provider]
  const auto = mapped === AUTO
  const base = typeof mapped === 'string' && mapped !== '' && !auto ? trimBase(mapped) : null
  return {
    base,
    auto,
    model: typeof target.model === 'string' && target.model !== '' ? target.model : null,
  }
}

function firstGpu(hardware, devices) {
  const list = Array.isArray(devices) ? devices.filter(device => device !== null && typeof device === 'object') : []
  if (list.length > 0) {
    // PCIe probe order is not the engine's order: the card that actually holds
    // the model is the one maxing its memory, not the one numbered 0.
    const best = list.reduce((winner, device) => (num(device.util) ?? 0) > (num(winner.util) ?? 0) ? device : winner)
    return { ...best, count: list.length }
  }
  const gpus = hardware?.gpus
  if (Array.isArray(gpus) && gpus.length > 0 && gpus[0] !== null && typeof gpus[0] === 'object') {
    return { ...gpus[0], count: gpus.length }
  }
  const util = num(hardware?.gpu_util)
  const used = num(hardware?.gpu_mem_used)
  const total = num(hardware?.gpu_mem_total)
  if (util === null && used === null && total === null) return null
  return { index: null, util, mem_used: used, mem_total: total, temp: num(hardware?.gpu_temp), power: num(hardware?.gpu_power), power_limit: num(hardware?.gpu_power_limit), count: null }
}

function health(live, cacheView) {
  const state = live?.state ?? 'unknown'
  // An engine that answers without a live section is not a healthy engine: say
  // so instead of painting a green dot on a payload we cannot read.
  if (state === 'unknown' || state === 'unloaded') return { level: 'offline', label: state === 'unknown' ? '未知' : '未加载' }
  if (state === 'reading') return { level: 'busy', label: '预填充' }
  if (state === 'generating') return num(live?.queued) > 0 ? { level: 'warn', label: '排队' } : { level: 'ok', label: '解码中' }
  const refused = num(cacheView?.refused)
  if (refused !== null && refused > 0) return { level: 'warn', label: '缓存驱逐' }
  if (num(live?.queued) > 0) return { level: 'warn', label: '排队' }
  return { level: 'ok', label: '空闲' }
}

// The engine reports one request's row plus lifetime counters; condense them to
// what a one-line bar can honestly show.
function condense(base, metrics, telemetry = null, memory = null) {
  const engine = metrics?.engine ?? {}
  const live = metrics?.live ?? {}
  const hardware = metrics?.hardware ?? {}
  const totals = metrics?.totals ?? {}
  const cacheView = metrics?.conversation_cache ?? {}
  const last = Array.isArray(metrics?.requests) && metrics.requests.length > 0 ? metrics.requests[0] : null
  const slots = Array.isArray(live?.slots) ? live.slots : []
  const busySlots = slots.filter(slot => slot && slot.state && slot.state !== 'idle').length
  const devices = Array.isArray(telemetry?.devices) ? telemetry.devices : (Array.isArray(metrics?.devices) ? metrics.devices : null)
  const telemetryRates = telemetry?.rates ?? {}

  const offered = num(totals.drafts_offered)
  const accepted = num(totals.drafts_accepted)
  const specAccept = offered !== null && accepted !== null && offered > 0 ? 1 + accepted / offered : null

  const reuse = ratio(cacheView.reused_tokens, cacheView.prompt_tokens)
  const liveReuse = ratio(live.reused, live.prompt_tokens)

  const gpu = firstGpu(hardware, devices)
  // The engine numbers its cards by probe order, and on a Ryzen desktop the
  // integrated Radeon can take the first slot while the model runs on the card.
  // The name is the only honest label, so carry it and drop the index.
  const gpuName = typeof gpu?.name === 'string' && gpu.name !== ''
    ? gpu.name
    : (typeof metrics?.hardware_static?.gpu_name === 'string' ? metrics.hardware_static.gpu_name : null)
  const pcie = hardware?.gpu_pcie_bottleneck ?? null
  let badge = null
  // No 显存瓶颈 badge: on this machine the card sitting at 90%+ memory is the
  // normal state (the model plus a full KV cache), not a bottleneck worth a red
  // dot. The warn-level badges below stay.
  if (pcie !== null && num(pcie?.width) !== null && num(pcie?.width_max) !== null && pcie.width < pcie.width_max) badge = { level: 'warn', label: '带宽受限' }
  else if (num(gpu?.temp) !== null && gpu.temp >= 85) badge = { level: 'warn', label: '温度高' }

  const completedTtft = num(last?.first_engine_token_s) === null ? null : Math.round(last.first_engine_token_s * 1000)
  // A request that is still in its prompt pass has no settled TTFT yet. Reporting
  // the previous request's number as if it belonged to this one is worse than a
  // growing estimate, so the prompt pass reports the wait so far; the decode
  // phase then keeps the value observed when the prompt pass ended (`memory`),
  // because by then the prefill time can no longer be measured directly.
  const liveElapsed = num(live?.elapsed_s)
  const remembered = num(memory?.liveTtft)
  let runningTtft = null
  if (live.state === 'reading' && liveElapsed !== null) runningTtft = Math.round(liveElapsed * 1000)
  else if (live.state === 'generating' && remembered !== null) runningTtft = Math.round(remembered)
  const ttftMs = runningTtft ?? completedTtft
  const positives = (...values) => {
    for (const value of values) {
      const number = num(value)
      if (number !== null && number > 0) return number
    }
    return null
  }
  const decodeRate = positives(live?.tok_s, telemetryRates.answer_tok_s, last?.decode_tok_s)
  // An idle engine reports 0t/s everywhere, yet the last request still knows what
  // its prompt pass achieved: keep that number rather than printing a dash.
  // `prompt_ms` is the time the engine spent reading the tokens it actually read;
  // the conversation cache's reused prefix was never read, so dividing the whole
  // prompt by that time is not a rate — on a mostly-cached prompt it printed
  // 30000+ t/s once the request ended. Mirror the engine's own `request_timings`
  // (serve/server_parts/core.py): divide the tokens read (`prompt_read`, else
  // the whole prompt minus the reused share) by `prompt_ms`.
  const lastPrefill = (() => {
    const promptMs = num(last?.prompt_ms)
    const total = num(last?.prompt_tokens)
    if (promptMs === null || promptMs <= 0 || total === null) return null
    const read = num(last?.prompt_read) ?? Math.max(0, total - (num(last?.reused) ?? 0))
    return read > 0 ? read / (promptMs / 1000) : null
  })()
  const prefillRate = positives(live?.prefill_tok_s_mean, telemetryRates.prefill_tok_s, hardware.prefill_tok_s_mean, live?.tok_s_mean, lastPrefill)
  const promptRead = num(live?.prompt_read)
  const promptTotal = num(live?.prompt_total)
  const progress = num(promptRead) !== null && num(promptTotal) !== null && promptTotal > 0
    ? Math.min(1, Math.max(0, promptRead / promptTotal))
    : null

  return {
    base,
    model: typeof engine.model === 'string' && engine.model !== '' ? engine.model : null,
    backend: typeof engine.backend === 'string' ? engine.backend : null,
    arch: typeof engine.arch === 'string' ? engine.arch : null,
    drafting: typeof engine.drafting === 'string' ? engine.drafting : null,
    state: typeof live.state === 'string' ? live.state : 'unknown',
    phase: typeof live.phase === 'string' ? live.phase : null,
    health: health(live, cacheView),
    queue: {
      queued: num(live.queued) ?? 0,
      running: num(live.running) ?? (live.state === 'reading' || live.state === 'generating' ? 1 : 0),
      parallel: num(live.parallel),
      busySlots,
    },
    rates: {
      decode: decodeRate,
      prefill: prefillRate,
      ttftMs,
      // A TTFT measured while the request is still running is a lower bound: the
      // bar marks it so nobody reads it as the final number.
      ttftLive: runningTtft !== null,
      progress,
      generated: num(live.generated),
      elapsedS: num(live.elapsed_s),
    },
    cache: {
      reuse: liveReuse ?? reuse,
      lifetime: reuse,
      reusedTokens: num(cacheView.reused_tokens),
      promptTokens: num(cacheView.prompt_tokens),
      maxContext: num(engine.max_context),
    },
    spec: { accept: specAccept, offered, accepted },
    gpu: gpu === null ? null : {
      name: gpuName,
      util: num(gpu.util),
      memUsed: num(gpu.mem_used),
      memTotal: num(gpu.mem_total),
      temp: num(gpu.temp),
      power: num(gpu.power),
      powerLimit: num(gpu.power_limit),
      count: num(gpu.count),
    },
    host: {
      // The registry's full string ("Intel(R) Core(TM) i5-14600K") — the client
      // trims it to the model number for the bar label.
      cpuName: typeof metrics?.hardware_static?.cpu_name === 'string' && metrics.hardware_static.cpu_name !== ''
        ? metrics.hardware_static.cpu_name
        : null,
      cpu: num(hardware.cpu),
      ramUsed: num(hardware.ram_used),
      ramTotal: num(hardware.ram_total),
    },
    badge,
    at: Date.now(),
  }
}

async function fetchJson(url, config) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.timeoutMs)
  timer.unref?.()
  try {
    const headers = { accept: 'application/json' }
    if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`
    const response = await fetch(url, { headers, signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function probe(base, config) {
  const root = trimBase(base)
  // `/metrics` carries the live counters; `/v1/telemetry` adds the per-device
  // array and the engine's own rate window. A server that predates the
  // telemetry schema still renders, just with fewer numbers.
  const [metrics, telemetry] = await Promise.all([
    fetchJson(`${root}/metrics`, config),
    fetchJson(`${root}/v1/telemetry`, config).catch(() => null),
  ])
  // The prompt pass ends before the decode phase is observable, so the last
  // measured wait is recorded first and reused for the rest of this request.
  const state = metrics?.live?.state
  const elapsedMs = num(metrics?.live?.elapsed_s) === null ? null : Math.round(metrics.live.elapsed_s * 1000)
  if (state === 'reading' && elapsedMs !== null) memory.set(root, { liveTtft: elapsedMs, at: Date.now() })
  else if (state !== 'generating') memory.delete(root)
  return condense(root, metrics, telemetry, memory.get(root) ?? null)
}

function scanPorts(config) {
  if (Array.isArray(config.ports) && config.ports.length > 0) return config.ports.filter(port => Number.isInteger(port) && port > 0 && port < 65536)
  const ports = []
  for (let port = PORT_FIRST; port <= PORT_LAST; port += 1) ports.push(port)
  // The bundled Qwen4 provider is known to sit one jump above the gyro range.
  for (const port of [8085, 8086, 8087]) if (!ports.includes(port)) ports.push(port)
  return ports
}

function candidateBases(config) {
  if (Array.isArray(config.servers) && config.servers.length > 0) return config.servers.map(trimBase)
  return scanPorts(config).map(port => `http://127.0.0.1:${port}`)
}

function rank(view) {
  if (view.state === 'reading') return 0
  if (view.state === 'generating') return 1
  if (view.state === 'idle') return 2
  return 3
}

/**
 * Probe the engine that serves the session's selection.
 * A mapped provider is probed at its one address; `auto` falls back to the
 * configured servers / port sweep and keeps only engines naming the same model;
 * a route with no entry is not local, so nothing is probed at all.
 * @param config - normalized plugin configuration.
 * @param force - ignore the cache interval.
 * @param target - the session's provider route and model id.
 * @returns the snapshot the dock renders, including whether it may render at all.
 */
async function collect(config, force, target) {
  const resolved = resolveTarget(config, target)
  if (resolved.base === null && !resolved.auto) {
    // Not a local route: no address to ask, and no engine can start serving it
    // without the session switching models. Report it as such, probe nothing.
    return {
      ok: true,
      active: false,
      reason: 'not-local',
      mapped: false,
      provider: target.provider,
      model: target.model,
      engines: [],
      fullScan: false,
      scanned: 0,
      at: Date.now(),
    }
  }
  const bases = resolved.base !== null ? [resolved.base] : candidateBases(config)
  const full = force || knownLive.size === 0 || Date.now() >= nextFullScanAt
  let targets = full ? bases : bases.filter(base => knownLive.has(base))
  // Nothing known-live survived (for example every engine was closed): rescan
  // the whole range instead of reporting an empty bar forever.
  if (targets.length === 0) targets = bases
  const settled = await Promise.allSettled(targets.map(base => probe(base, config)))

  const live = []
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index]
    const base = trimBase(targets[index])
    if (result.status === 'fulfilled') {
      knownLive.add(base)
      live.push(result.value)
      continue
    }
    knownLive.delete(base)
  }
  live.sort((a, b) => rank(a) - rank(b) || a.base.localeCompare(b.base))

  let engines = live
  let reason = 'matched'
  if (resolved.auto) {
    // Swept route: the only honest signal is the engine naming the same weights.
    engines = resolved.model === null ? [] : live.filter(view => sameModel(view.model, resolved.model))
    if (engines.length === 0) reason = 'no-match'
  } else if (resolved.model !== null) {
    // The port map can go stale (a route re-pointed in the Models page), and a
    // wrong port's numbers are worse than none: require the engine to agree.
    const agree = engines.filter(view => view.model === null || sameModel(view.model, resolved.model))
    if (agree.length === 0 && engines.length > 0) {
      engines = []
      reason = 'model-mismatch'
    }
  }
  if (engines.length === 0 && reason === 'matched') reason = 'offline'
  if (full) nextFullScanAt = Date.now() + config.rescanMs
  return {
    ok: true,
    active: engines.length > 0,
    reason,
    // Every route that reaches here is local (a non-local one returned above), so
    // the bar keeps asking: an engine that is merely not up yet can still start.
    mapped: true,
    provider: target.provider,
    model: target.model,
    engines,
    fullScan: full,
    scanned: targets.length,
    at: Date.now(),
  }
}

function targetKey(target) {
  return `${target.provider}\u0000${target.model}`
}

function snapshot(config, force, target) {
  // No selection means no dock: a session that has not chosen a model yet is not
  // running on a local engine, and guessing would resurrect the bug this exists
  // to fix.
  if (target.provider === '') {
    return Promise.resolve({ ok: true, active: false, reason: 'no-selection', engines: [], at: Date.now() })
  }
  const key = targetKey(target)
  const fresh = !force && cache.value !== null && cache.key === key && Date.now() - cache.at < config.minIntervalMs
  if (fresh) return Promise.resolve(cache.value)
  if (cache.inflight !== null && cache.key === key) return cache.inflight
  cache.key = key
  cache.inflight = collect(config, force, target)
    .then(value => {
      cache.value = value
      cache.at = Date.now()
      return value
    })
    .catch(error => ({ ok: false, active: false, engines: [], at: Date.now(), error: String(error?.message ?? error) }))
    .finally(() => { cache.inflight = null })
  return cache.inflight
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(text))
  res.end(text)
}

/** Read the session selection the client forwarded. */
function requestTarget(url) {
  let parsed
  try {
    parsed = new URL(typeof url === 'string' ? url : '/', 'http://127.0.0.1')
  } catch {
    return { provider: '', model: '' }
  }
  const provider = parsed.searchParams.get('provider') ?? ''
  const model = parsed.searchParams.get('model') ?? ''
  return { provider: provider.trim(), model: model.trim() }
}

function normalize(config) {
  const incoming = config !== null && typeof config === 'object' ? config : {}
  const servers = Array.isArray(incoming.servers)
    ? incoming.servers.filter(base => typeof base === 'string' && base.trim() !== '').map(trimBase)
    : []
  const ports = Array.isArray(incoming.ports)
    ? incoming.ports.map(Number).filter(port => Number.isInteger(port) && port > 0 && port < 65536)
    : []
  // The provider map starts from the shipped local routes so the dock works out
  // of the box; a configured entry overrides one, and `false` removes one.
  const providers = { ...DEFAULT_PROVIDERS }
  const configured = incoming.providers !== null && typeof incoming.providers === 'object' ? incoming.providers : {}
  for (const [provider, base] of Object.entries(configured)) {
    if (typeof base === 'string' && base.trim() !== '') providers[provider] = trimBase(base)
    else if (base === false || base === null) delete providers[provider]
  }
  return {
    ...DEFAULTS,
    ...incoming,
    servers,
    // An explicit server list wins; otherwise scan the configured port range.
    ports: servers.length > 0 ? [] : ports,
    providers,
    apiKey: typeof incoming.apiKey === 'string' ? incoming.apiKey : '',
    timeoutMs: num(incoming.timeoutMs) ?? DEFAULTS.timeoutMs,
    minIntervalMs: num(incoming.minIntervalMs) ?? DEFAULTS.minIntervalMs,
    rescanMs: num(incoming.rescanMs) ?? DEFAULTS.rescanMs,
    maxEngines: num(incoming.maxEngines) ?? DEFAULTS.maxEngines,
    routePrefix: typeof incoming.routePrefix === 'string' && incoming.routePrefix !== '' ? incoming.routePrefix : DEFAULTS.routePrefix,
  }
}

export const name = 'dsh-strata-dock'
export const inject = ['webServer']

export function apply(ctx, config) {
  CONFIG = normalize(config)
  knownLive.clear()
  nextFullScanAt = 0

  ctx.effect(() => {
    const off = ctx.webServer.register({
      kind: 'exact',
      path: `${CONFIG.routePrefix}/state`,
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'GET only' })
          return
        }
        const force = typeof req.url === 'string' && req.url.includes('fresh=1')
        try {
          sendJson(res, 200, await snapshot(CONFIG, force, requestTarget(req.url)))
        } catch (error) {
          sendJson(res, 500, { ok: false, active: false, engines: [], error: String(error?.message ?? error) })
        }
      },
    })
    return () => { off() }
  }, 'dsh-strata-dock: web route')
}

export { DEFAULT_PROVIDERS, condense, health, normalize, requestTarget, resolveTarget, sameModel }
