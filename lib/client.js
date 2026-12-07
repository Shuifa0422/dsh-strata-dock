window.__ModuleLoader__.load({
  id: 'dsh-strata-dock',
  factory: (require) => {
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')

    const CSS_ID = 'dsh-strata-dock/styles'
    const ROUTE = '/api/strata-dock/state'
    // The dock follows the engine: a fast tick while a prompt is read or a
    // message decoded, a slow one while it sits idle, and a lazy one while the
    // selected engine is simply not up yet — that last cadence exists so an
    // engine starting later is noticed without a reload.
    const POLL_BUSY_MS = 700
    const POLL_IDLE_MS = 5000
    const POLL_OFF_MS = 15000

    const CSS = `
      .dsdock{display:flex;flex-direction:column;gap:4px;padding:6px 2px 0;color:var(--dsw-alias-label-tertiary,#a4a9b2);font:400 .75rem/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums;flex:1 0 100%;max-width:100%;min-width:0;overflow:hidden}
      div:has(> .dsdock){flex-wrap:wrap;row-gap:2px}
      .dsdock-row{display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:hidden;max-width:100%}
      .dsdock-row-host{justify-content:center;color:var(--dsw-alias-label-secondary,#d0d4dc);font-size:.6875rem}
      .dsdock-row-eng{justify-content:center;flex-wrap:wrap;row-gap:3px}
      .dsdock-sep{color:var(--dsw-alias-border-base,#3a3e47);opacity:.9}
      .dsdock-bar{color:var(--dsw-alias-border-base,#3a3e47);opacity:.75;margin:0 1px}
      .dsdock-k{color:var(--dsw-alias-label-tertiary,#a4a9b2);font-weight:500;margin-right:3px}
      .dsdock-v{color:var(--dsw-alias-label-primary,#f4f6f8);font-weight:600}
      .dsdock-dim{color:var(--dsw-alias-label-tertiary,#a4a9b2);font-weight:500}
      .dsdock-dot{width:7px;height:7px;border-radius:999px;background:#68707d;flex:0 0 auto;display:inline-block;margin-right:4px}
      .dsdock-dot[data-level=ok]{background:#35c759}
      .dsdock-dot[data-level=busy]{background:#4a9eff;box-shadow:0 0 0 3px #4a9eff22;animation:dsdock-pulse 1.2s ease-in-out infinite}
      .dsdock-dot[data-level=warn]{background:#f5a623}
      .dsdock-dot[data-level=error]{background:#ff5c5c;box-shadow:0 0 0 3px #ff5c5c22}
      .dsdock-dot[data-level=offline]{background:#68707d}
      .dsdock-badge{font-size:.6875rem;font-weight:600;padding:0 5px;border-radius:5px;line-height:1.5}
      .dsdock-badge[data-level=warn]{color:#f5a623;background:#f5a6231f}
      .dsdock-model{color:var(--dsw-alias-label-primary,#f4f6f8);font-weight:600;max-width:230px;overflow:hidden;text-overflow:ellipsis}
      .dsdock-decode{color:var(--dsw-alias-label-primary,#f4f6f8);font-weight:700;font-size:.8125rem}
      .dsdock-live{opacity:.75}
      .dsdock-toggle{cursor:pointer;color:var(--dsw-alias-label-tertiary,#a4a9b2);font-size:.6875rem;padding:0 4px;border-radius:4px;user-select:none;flex:0 0 auto}
      .dsdock-toggle:hover{background:var(--dsw-alias-background-hover,#2a2d34);color:var(--dsw-alias-label-primary,#f4f6f8)}
      .dsdock-panel{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 16px;padding:8px 10px;margin:0 0 4px;border:1px solid var(--dsw-alias-border-base,#3a3e47);border-radius:7px;background:var(--dsw-alias-background-base,#202124);font-size:.6875rem;max-height:190px;overflow:auto;width:100%;max-width:1000px;justify-self:center}
      .dsdock-cell{display:flex;gap:8px;min-width:0;align-items:baseline}
      .dsdock-panel-k{color:var(--dsw-alias-label-tertiary,#a4a9b2);white-space:nowrap;flex:0 0 auto}
      .dsdock-panel-v{color:var(--dsw-alias-label-primary,#f4f6f8);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
      .dsdock-title{grid-column:1/-1;color:var(--dsw-alias-label-secondary,#d0d4dc);font-weight:650;margin-bottom:2px}
      .dsdock-split{grid-column:1/-1;height:1px;background:var(--dsw-alias-border-base,#3a3e47);margin:3px 0}
      @keyframes dsdock-pulse{50%{opacity:.45}}
      @media(prefers-reduced-motion:reduce){.dsdock-dot{animation:none}}
      @media(max-width:620px){.dsdock-model{max-width:120px}.dsdock-row{font-size:.6875rem}}
    `

    function has(value) { return typeof value === 'number' && Number.isFinite(value) }
    function pct(value) { return has(value) ? `${Math.round(value * 100)}%` : '—' }
    function share(value) { return has(value) ? `${Math.round(value * 100)}%` : '—' }
    function bytes(value) {
      if (!has(value)) return '—'
      if (value >= 1099511627776) return `${(value / 1099511627776).toFixed(2)}T`
      if (value >= 1073741824) {
        const gib = value / 1073741824
        return `${gib >= 1000 ? `${(gib / 1024).toFixed(1)}T` : gib.toFixed(2)}G`
      }
      return `${Math.round(value / 1048576)}M`
    }
    function watts(value) { return has(value) ? `${Math.round(value)}W` : null }
    function degree(value) { return has(value) ? `${Math.round(value)}℃` : null }
    function tps(value) { return has(value) ? `${Math.round(value)}t/s` : null }
    function latency(ms) {
      if (!has(ms)) return null
      if (ms < 1000) return `${Math.round(ms)}ms`
      return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)}s`
    }
    function acceptLength(value) { return has(value) ? value.toFixed(2) : null }
    // A Strata engine names its file `Qwen4-35B-A3B-Balanced.strata`; the bar
    // wants the model, not the container suffix.
    function modelName(server) {
      const name = typeof server?.model === 'string' ? server.model : null
      if (name === null) return server?.state === 'unloaded' ? '未加载模型' : 'model'
      return name.replace(/\.(strata|gguf|safetensors)$/i, '')
    }
    // "Intel(R) Core(TM) i5-14600K" is the registry's marketing string; the bar
    // wants the model number. The "8-Core Processor" tail and Intel's vendor
    // prefix go; "AMD Ryzen …" keeps its Ryzen line so two AMD chips stay told
    // apart.
    function cpuName(name) {
      if (typeof name !== 'string' || name === '') return null
      return name
        .replace(/\((?:R|TM)\)/gi, '')
        .replace(/^\s*Intel\s+(?:Core\s+)?/i, '')
        .replace(/\s+\d+\s*-?\s*Core\b.*$/i, '')
        .replace(/\s+CPU\s*@.*$/i, '')
        .trim() || null
    }
    function slots(queue) {
      const queued = has(queue?.queued) ? queue.queued : 0
      const running = has(queue?.running) ? queue.running : 0
      const parallel = has(queue?.parallel) && queue.parallel > 0 ? queue.parallel : null
      return { queued, running, parallel }
    }
    // "AMD Radeon RX 6800" is what the driver calls the card; the bar only needs
    // the part that tells two cards apart.
    function cardName(name) {
      if (typeof name !== 'string' || name === '') return null
      return name
        .replace(/^AMD\s+(?:Radeon\b\s*)?(?:\(TM\)\s*)?/i, '')
        .replace(/^NVIDIA\s+(?:GeForce\s*)?/i, '')
        .replace(/^Intel\s+(?:Arc\s*)?(?:\(R\)\s*)?/i, '')
        .replace(/\((TM|R)\)/gi, '')
        .trim() || null
    }

    function Part({ label, value, dim = false }) {
      if (value === null || value === undefined || value === '') return null
      const body = jsx('span', { className: dim ? 'dsdock-dim' : 'dsdock-v', children: value })
      if (label === null || label === undefined || label === '') return body
      return jsxs('span', { children: [jsx('span', { className: 'dsdock-k', children: label }), body] })
    }

    function Dot({ level }) { return jsx('i', { className: 'dsdock-dot', 'data-level': level ?? 'offline' }) }

    function HostRow({ server }) {
      if (server === null) return null
      const host = server.host ?? {}
      const gpu = server.gpu ?? null
      const cpuLabel = cpuName(host.cpuName) ?? 'CPU'
      const parts = []
      if (has(host.cpu)) parts.push(jsx(Part, { label: cpuLabel, value: pct(host.cpu / 100) }, 'cpu'))
      if (has(host.ramUsed) && has(host.ramTotal)) parts.push(jsx(Part, { label: '内存', value: pct(host.ramUsed / host.ramTotal) }, 'ram'))
      if (parts.length === 0 && gpu === null) return null
      const gpuParts = []
      if (gpu !== null) {
        const tag = cardName(gpu.name)
        if (has(gpu.util)) gpuParts.push(jsx(Part, { label: tag === null ? 'SM' : `${tag} SM`, value: pct(gpu.util / 100) }, 'sm'))
        if (has(gpu.memUsed) && has(gpu.memTotal)) gpuParts.push(jsx(Part, { label: '显存', value: `${bytes(gpu.memUsed)}/${bytes(gpu.memTotal)}` }, 'vram'))
        if (has(gpu.power)) gpuParts.push(jsx(Part, { label: '', value: has(gpu.powerLimit) ? `${Math.round(gpu.power)}/${Math.round(gpu.powerLimit)}W` : watts(gpu.power) }, 'power'))
        if (has(gpu.temp)) gpuParts.push(jsx(Part, { label: '', value: degree(gpu.temp) }, 'temp'))
      }
      const children = []
      parts.forEach((node, index) => {
        if (index > 0) children.push(jsx('span', { className: 'dsdock-bar', children: '·' }, `h${index}`))
        children.push(node)
      })
      if (gpuParts.length > 0) {
        if (children.length > 0) children.push(jsx('span', { className: 'dsdock-sep', children: '│' }, 'hsep'))
        gpuParts.forEach((node, index) => {
          if (index > 0) children.push(jsx('span', { className: 'dsdock-bar', children: '·' }, `g${index}`))
          children.push(node)
        })
      }
      if (server.badge) children.push(jsx('span', { className: 'dsdock-badge', 'data-level': server.badge.level, children: `●${server.badge.label}` }, 'badge'))
      return jsx('div', { className: 'dsdock-row dsdock-row-host', children })
    }

    function EngineRow({ server, onToggle, expanded }) {
      const rates = server?.rates ?? {}
      const spec = server?.spec ?? {}
      const health = server?.health ?? { level: 'offline', label: '离线' }
      // Strata calls the prompt pass "reading"; the bar says 预填充, the same word
      // the engine dashboards use. The stage word doubles as the state read-out,
      // so the bar never prints it twice.
      const stage = server?.state === 'reading'
        ? (has(rates.progress) ? `预填充 ${pct(rates.progress)}` : '预填充')
        : (server?.state === 'generating' ? '解码中' : health.label)
      const children = [
        jsx(Dot, { level: health.level }, 'dot'),
        jsx('span', { className: 'dsdock-v', children: stage }, 'stage'),
      ]
      // Decode speed is the number the bar exists for: it gets its own weight.
      children.push(jsx('span', { className: 'dsdock-sep', children: '│' }, 's1'))
      children.push(jsxs('span', { children: [
        jsx('span', { className: 'dsdock-k', children: '解码' }),
        jsx('span', { className: 'dsdock-decode', children: tps(rates.decode) ?? '—' }),
      ] }, 'dec'))
      children.push(jsx('span', { className: 'dsdock-sep', children: '│' }, 's2'))
      children.push(jsxs('span', { children: [
        jsx('span', { className: 'dsdock-k', children: 'TTFT' }),
        jsx('span', { className: rates.ttftLive === true ? 'dsdock-v dsdock-live' : 'dsdock-v', children: rates.ttftLive === true ? `${latency(rates.ttftMs) ?? ''}…` : (latency(rates.ttftMs) ?? '—') }),
      ] }, 'ttft'))
      children.push(jsx('span', { className: 'dsdock-sep', children: '│' }, 's3'))
      children.push(jsxs('span', { children: [
        jsx('span', { className: 'dsdock-k', children: '预填' }),
        jsx('span', { className: 'dsdock-v', children: tps(rates.prefill) ?? '—' }),
      ] }, 'pf'))
      if (spec.accept !== null) children.push(jsx('span', { className: 'dsdock-sep', children: '│' }, 's4'), jsxs('span', { children: [jsx('span', { className: 'dsdock-k', children: '投机' }), jsx('span', { className: 'dsdock-v', children: acceptLength(spec.accept) })] }, 'spec'))
      children.push(jsx('span', { className: 'dsdock-toggle', onClick: onToggle, role: 'button', children: expanded ? '收起' : '详情' }, 'toggle'))
      return jsx('div', { className: 'dsdock-row dsdock-row-eng', children })
    }

    function panelRows(server) {
      const rates = server?.rates ?? {}
      const cache = server?.cache ?? {}
      const spec = server?.spec ?? {}
      const gpu = server?.gpu ?? null
      const host = server?.host ?? {}
      const cpuLabel = cpuName(host.cpuName) ?? 'CPU'
      const rows = []
      const push = (key, value) => {
        if (value === null || value === undefined || value === '') return
        rows.push(jsxs('span', { className: 'dsdock-cell', children: [jsx('span', { className: 'dsdock-panel-k', children: key }), jsx('span', { className: 'dsdock-panel-v', children: value })] }, `c${rows.length}`))
      }
      push('模型', modelName(server))
      push('引擎状态', server?.state === 'unloaded' ? '未加载' : (server?.state ?? '—'))
      push('架构 / 后端', [server?.arch, server?.backend].filter(value => typeof value === 'string' && value !== '').join(' / ') || null)
      push('投机草稿', typeof server?.drafting === 'string' && server.drafting !== '' ? server.drafting : null)
      push('上下文上限', has(cache.maxContext) ? `${cache.maxContext} tok` : null)
      push('本次预填充', has(rates.prefill) ? tps(rates.prefill) : null)
      push('本次解码', has(rates.decode) ? tps(rates.decode) : null)
      push('首字延迟', has(rates.ttftMs) ? `${latency(rates.ttftMs)}${rates.ttftLive === true ? '… 计时中' : ''}` : null)
      push('已生成', has(rates.generated) ? `${rates.generated} tok` : null)
      push('本次用时', has(rates.elapsedS) ? `${rates.elapsedS}s` : null)
      push('提示词复用(本会话)', share(cache.reuse))
      push('提示词复用(累计)', share(cache.lifetime))
      push('复用 / 读取 tokens', has(cache.reusedTokens) && has(cache.promptTokens) ? `${cache.reusedTokens} / ${cache.promptTokens}` : null)
      push('投机接受长度', acceptLength(spec.accept))
      push('投机 offered / accepted', has(spec.offered) && has(spec.accepted) ? `${spec.offered} / ${spec.accepted}` : null)
      if (gpu !== null) {
        rows.push(jsx('span', { className: 'dsdock-split' }, 'split'))
        push('显卡', gpu.name ?? `GPU${gpu.index ?? 0}`)
        push('算力 / 显存', `${pct((gpu.util ?? 0) / 100)} / ${has(gpu.memUsed) && has(gpu.memTotal) ? `${bytes(gpu.memUsed)} / ${bytes(gpu.memTotal)}` : '—'}`)
        push('功耗', has(gpu.power) ? (has(gpu.powerLimit) ? `${Math.round(gpu.power)} / ${Math.round(gpu.powerLimit)}W` : watts(gpu.power)) : null)
        push('温度', degree(gpu.temp))
      }
      push(has(host.cpu) ? `${cpuLabel} / 内存` : 'CPU / 内存', has(host.cpu) ? `${Math.round(host.cpu)}% / ${has(host.ramUsed) && has(host.ramTotal) ? pct(host.ramUsed / host.ramTotal) : '—'}` : null)
      if (server?.badge) push('瓶颈', server.badge.label)
      return rows
    }

    function Panel({ engines }) {
      const children = []
      engines.forEach((server, index) => {
        if (index > 0) children.push(jsx('span', { className: 'dsdock-split' }, `sep${index}`))
        children.push(jsx('span', { className: 'dsdock-title', children: `${modelName(server)} · ${server.base}` }, `t${index}`))
        children.push(...panelRows(server))
      })
      return jsx('div', { className: 'dsdock-panel', children })
    }

    // The session's own model choice, read from the `modelSelection` projection
    // every session-scope slot receives. `next` already falls back to
    // `lastUsed`, so one read answers "which route is this conversation on".
    function chosenSelection(value) {
      if (value === null || typeof value !== 'object') return null
      const pick = value.next ?? value.lastUsed ?? null
      if (pick === null || typeof pick !== 'object') return null
      const provider = typeof pick.provider === 'string' ? pick.provider : ''
      const model = typeof pick.model === 'string' ? pick.model : ''
      return provider === '' ? null : { provider, model }
    }

    // Stand-in for a mount that was handed no projection seat (a harness, or a
    // host that does not project). It keeps the hook call unconditional so the
    // component's hook order never depends on its props.
    const absentProjection = () => undefined

    function StrataDock(props) {
      const useProjection = typeof props?.useProjection === 'function' ? props.useProjection : absentProjection
      const selection = useProjection('modelSelection')
      const chosen = chosenSelection(selection)
      const provider = chosen === null ? '' : chosen.provider
      const model = chosen === null ? '' : chosen.model
      const key = `${provider}\u0000${model}`

      const [data, setData] = React.useState({ key: '', body: null })
      const [expanded, setExpanded] = React.useState(false)

      React.useEffect(() => {
        // No selection yet: this session is not running a local engine, so there
        // is nothing to poll for and nothing to draw.
        if (provider === '') return undefined
        let alive = true
        let timer = null
        const url = `${ROUTE}?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`
        const tick = async () => {
          let next = POLL_IDLE_MS
          try {
            const response = await fetch(url, { headers: { accept: 'application/json' } })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const body = await response.json()
            if (!alive) return
            setData({ key, body: body !== null && typeof body === 'object' ? body : null })
            // Only an engine that is actually serving THIS session's model earns
            // the fast cadence. A route the host does not know to be local can
            // never produce a reading without the session switching models, and
            // the effect re-runs on that switch, so it stops asking entirely.
            const engines = Array.isArray(body?.engines) ? body.engines : []
            const busy = engines.some(engine => engine?.state === 'reading' || engine?.state === 'generating')
            next = body?.active === true
              ? (busy ? POLL_BUSY_MS : POLL_IDLE_MS)
              : (body?.mapped === true ? POLL_IDLE_MS : null)
          } catch {
            if (!alive) return
            // A transport failure is not a reading: clear the bar rather than
            // print an error the user never asked to see.
            setData({ key, body: null })
            next = POLL_OFF_MS
          }
          // `null` is the one cadence that means "do not ask again".
          if (alive && next !== null) timer = setTimeout(tick, next)
        }
        tick()
        return () => { alive = false; if (timer !== null) clearTimeout(timer) }
      }, [provider, model])

      // A different model means a different engine: drop the panel state so the
      // next engine does not open already expanded.
      React.useEffect(() => { setExpanded(false) }, [key])

      // Data read for a previous selection is not this selection's data.
      const body = data.key === key ? data.body : null
      // The host only marks the snapshot active when the engine it found serves
      // this session's model. Anything else renders exactly like the stock
      // composer: no row, no placeholder, no error text.
      if (provider === '' || body === null || body.active !== true) return null
      const engines = Array.isArray(body.engines) ? body.engines : []
      if (engines.length === 0) return null
      const shown = engines.slice(0, 2)
      const rest = engines.length - shown.length
      const hostSource = shown.find(engine => engine.gpu !== null || has(engine.host?.cpu)) ?? shown[0]
      // The panel sits ABOVE the two rows: the dock is pinned to the window
      // bottom, so a panel appended after the rows grows off-screen.
      return jsxs('section', { className: 'dsdock', 'data-dsh-strata-dock': '', children: [
        expanded ? jsx(Panel, { engines: shown }, 'panel') : null,
        jsx(HostRow, { server: hostSource }),
        ...shown.map((server, index) => jsx(EngineRow, { server, expanded, onToggle: () => setExpanded(value => !value) }, `eng${index}`)),
        rest > 0 ? jsx('div', { className: 'dsdock-row dsdock-row-eng', children: jsx('span', { className: 'dsdock-dim', children: `另有 ${rest} 个引擎在线` }) }, 'rest') : null,
      ] })
    }

    function apply(ctx) {
      if (typeof document !== 'undefined' && document.querySelector(`style[data-plugin-css="${CSS_ID}"]`) === null) {
        const style = document.createElement('style')
        style.dataset.pluginCss = CSS_ID
        style.textContent = CSS
        document.head.append(style)
      }
      ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({ name: 'conversation.composer.dock', id: 'dsh-strata-dock', order: 18 }, StrataDock))
    }

    return { apply, inject: ['slots'], share, bytes, latency, modelName, cardName, chosenSelection }
  },
})
