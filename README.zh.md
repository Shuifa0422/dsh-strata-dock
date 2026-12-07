# dsh-strata-dock

Strata 引擎的底栏读数条：在 DSH 输入框下方渲染两行实时数据，一行动的是**主机/显卡**，一行是**引擎**。样式参照社区里 SGLang / 系统监控那类底栏，但数据来自本地 Strata 的 `GET /metrics`（JSON）与 `GET /v1/telemetry`，因此在 AMD/ROCm 上同样可用。

```
i5-14600K 14% · 内存 64% │ RX 6800 SM 97% · 显存 15.5G/16G · 180W · 61℃
● 解码中 │ 解码 62t/s │ TTFT 545ms │ 预填 1180t/s │ 投机 3.86   详情
```

**只在当前会话确实选了本地 Strata 的模型时才出现。** 底栏从会话的 `modelSelection` 投影读出这一轮用的 `provider` / `model`，交给宿主映射到对应的本地端口，并再次核对引擎自报的模型名。以下任一情况都**完全不渲染**，输入框下方与原生 DSH 一模一样，没有占位、没有提示、没有报错：

- 当前会话用的是云端模型（例如 `workbuddy-global` / `deepseek-v4.1-flash`）；
- 会话还没选出模型；
- 端口上没有引擎在跑，或引擎报的模型与所选的不一致（比如路由被改指到别的端口）；
- 请求本身失败。

因此「本机开着 8080」不再等于「底栏该出现」——这正是这条规则的由来。

引擎行刻意只保留「阶段 + 解码 + TTFT + 预填（+ 投机）」：模型名在输入框里已经有了，队列和提示词复用 DSH 自己的统计行也已经给出，重复显示只是占地方。

- **解码**是当前这一刻的生成速度（`live.tok_s`）；引擎空闲时它报 0，那不是一个读数，于是回退到最近一次请求的 `decode_tok_s` / `telemetry.rates.answer_tok_s`，不会让数字闪成 0t/s。
- **TTFT** 与**预填 t/s** 是两个独立字段：前者是「等到第一个 token」的时间，后者是提示词阶段本身的吞吐。请求还在预填充时 TTFT 显示「已等待多久…」（带省略号），进入解码后沿用预填充结束时记下的那个值——这是唯一诚实的做法，因为过了那一刻就再也测不到预填充耗时了。
- **显卡按名字显示，不按编号**。引擎按探测顺序给卡编号，锐龙台式机上核显可能占 0 号，而模型跑在独显上；底栏因此取 `/v1/telemetry` 的 `devices[]` 里**最忙的那张卡**，并用 `hardware_static.gpu_name` 兜底，再用 `AMD Radeon (TM)` 之类的前缀裁短。显示 `RX 6800` 而不是 `GPU0`。
- **刷新节奏自适应**：引擎 `reading`/`generating` 时前端 700ms 一次，空闲时 5s 一次；宿主侧最小间隔 600ms，不会因为底栏而给引擎添负担。

点击「详情」展开完整读数（服务地址、上下文上限、已生成、本次用时、累计复用、投机 offered/accepted、显卡型号、瓶颈原因等）。明细面板向上展开，避免被窗口底边裁掉。

## 它读取什么

宿主侧**只探测当前会话所选 provider 对应的那个端口**（`providers` 映射）；路由写成 `auto` 时才回退到 `servers`/端口扫描，并只保留自报同一模型的实例。对每个应答的 Strata 实例取一次 JSON，只保留计数、耗时和硬件读数，经同源路由 `/api/strata-dock/state` 交给前端。**不读取、不保存提示词、消息正文、工具参数或密钥**，也不触发任何推理。底栏本身不打印 IP 或端口——地址只在展开的明细里出现。

用到的字段（缺失即不显示，不会编造）：

| 底栏片段 | 来源 |
| --- | --- |
| 阶段 预填充/解码中 | `live.state`（`reading`/`generating`），加上 `live.prompt_read / prompt_total` 的百分比 |
| 解码 t/s | `live.tok_s` → `telemetry.rates.answer_tok_s` → `requests[0].decode_tok_s`（取第一个 >0 的） |
| TTFT | 运行中：`live.elapsed_s`（预填充阶段）；已结束：`requests[0].first_engine_token_s` |
| 预填 t/s | `live.prefill_tok_s_mean` → `telemetry.rates.prefill_tok_s` → `hardware.prefill_tok_s_mean` → `live.tok_s_mean` → 已结束请求的**实读 tokens / prompt_ms**（`requests[0].prompt_read`，引擎没报时用 `prompt_tokens - reused`；**不是**整段提示词除以读取时间——缓存复用的前缀没有被读，那样算会在会话结束后报出几万 t/s 的假速度） |
| 投机 | `totals.drafts_offered`、`totals.drafts_accepted` → 接受长度 `1 + accepted/offered` |
| CPU / 内存 | 标签用 `hardware_static.cpu_name` 的型号（如 `i5-14600K`，去掉厂商前缀和 `8-Core Processor` 尾巴）；数值 `hardware.cpu`、`hardware.ram_used / ram_total`。CPU 温度引擎不报，也不从系统拿 |
| 显卡 | `telemetry.devices[]` 中最忙的一张（`util` / `mem_used` / `mem_total` / `temp` / `power` / `power_limit`），回退 `hardware.gpus[]`，再回退扁平的 `gpu_*`；名字回退 `hardware_static.gpu_name` |
| 瓶颈徽标 | `hardware.gpu_pcie_bottleneck` 位宽小于上限 → `带宽受限`；温度 ≥85℃ → `温度高`。（显存占用高不再报红色「显存瓶颈」——模型加满 KV 缓存时显存本来就接近占用上限，那不是瓶颈） |

## 配置

`providers` 是「provider 路由 → 本地引擎地址」的映射，默认按 profile 里 `llm-pi-ai` 的声明写好（strata→8080、strata-vision→8081、strata-inkling→8082、strata-gyro-m→8083、bonsai-96k→8085、bonsai-128k→8086、qwen4→8090）。**不在表里的路由一律当作非本地**：云端模型不会触发任何探测。**你在 Models 页把某条路由改指到别的端口时，请在这里同步**，否则底栏会因为引擎自报的模型对不上而保持沉默（沉默是安全的，但也就看不到读数了）。引擎端口会飘的场合，把该条写成 `auto`，改走端口扫描并只保留自报同一模型的实例。

要固定地址、换端口或改映射，在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: dsh-strata-dock
  name: dsh-strata-dock
  config:
    providers:                     # provider 路由 → 引擎地址；写 false 可删掉一条，写 auto 改走扫描
      strata: http://127.0.0.1:8080
      qwen4: auto
    servers:            # auto 路由要扫这些地址；不给就扫 ports
      - http://127.0.0.1:8080
      - http://127.0.0.1:8085
    ports: []           # auto 路由只想扫指定端口时填，例如 [8085, 8086]
    apiKey: ''          # 引擎设了 api_key 时填同一个值
    timeoutMs: 900      # 单次探测超时
    minIntervalMs: 600  # 宿主侧最小刷新间隔
    rescanMs: 30000     # 全端口重扫间隔
    maxEngines: 2       # 底栏最多并排显示几个引擎
```

前端节奏写在 `lib/client.js` 顶部：`POLL_BUSY_MS = 700`、`POLL_IDLE_MS = 5000`、`POLL_OFF_MS = 15000`。前两个用于引擎正在工作/空闲；`POLL_OFF_MS` 只用于请求失败后的退避。「选了本地模型但引擎还没起」也是 5s 一次，引擎一起来就自动出现，不用刷新页面；「这条路由根本不是本地」则问一次就不再问了。

## 安装

```sh
dsh plugin --profile desktop add <本目录>
```

或者手工：把本目录 `link:` 进 profile 的 `dependencies` 与 `dsh.profile.bundles`，重启 DSH Web，再 Ctrl+Shift+R 刷新页面。

## 边界

- 只请求 `/metrics` 与 `/v1/telemetry`，不改动引擎状态、不触发任何推理；当前会话没用本地模型、或引擎没起时，底栏整体不渲染，不占位置也不给数字。
- 只显示前两个在线引擎，更多的折叠成「另有 N 个引擎在线」。
- `first_engine_token_s` 是排队 + 预填充的总时长，所以已结束请求的 TTFT 偏保守；真正的内核预填充速度看「预填 t/s」。
- 只在 Web/Desktop 的输入框下方渲染，不改动会话事件，不注册任何工具。
- 判断依据是会话的 `modelSelection` 投影 + 引擎自报的 `engine.model`。若某条 provider 路由被改到映射表之外的端口，底栏会保持沉默——按上面的 `providers` 补一行即可。
