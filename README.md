# 演唱会现场声场引擎 (LiveConcertEngine)

> **零依赖、纯原生 Web Audio API 实现的 5 级物理声学演唱会现场模拟引擎**——把普通双声道录音室歌曲实时转化为置身万人体育馆 / 露天体育场的现场扩声体感，自带双击即开的纯中文交互试听与 24-bit WAV 离线渲染工作台。

[在线试听工作台（GitHub Pages）](https://scaiom.github.io/LiveConcertEngine/) · [快速体验](#快速体验与三行代码接入指南) · [五级物理声学架构](#五级物理声学信号链架构) · [三大场馆参数](#三大场馆声学参数一览) · [SDK API 速查](#sdk-核心-api-速查) · [开源协议](#运行测试与开源协议)

---

## 为什么普通混响不像真演唱会？

传统播放器自带的“演唱会 / 大厅”音效，往往只是把立体声原曲粗暴叠加一层固定衰减的廉价混响，结果总是**人声发虚、低频轰头、高频刺耳、像躲在澡堂里听手机外放**。

真正的万人演唱会现场听感，来自**大型吊挂线阵 PA 扩声、双 18 寸超低音音墙、开放式脱箱舞台声像、343 m/s 混凝土看台交叉反射，以及随副歌能量一起呼吸沸腾的万人声浪**的物理耦合。本引擎从第一性原理出发，将这套物理链路完整重构为 5 级纯原生 Web Audio 声学引擎：

| 听感维度 | 普通播放器混响 | 本引擎 5 级现场物理链路（LiveConcertEngine） |
| :--- | :--- | :--- |
| **声像定位与脱箱感** | 声音困在颅内中央发闷，主唱被湿声糊成一团 | **M/S 双耳脱箱前置舞台**：`13.5 ms (L) / 13.82 ms (R)` 经 `1.6 kHz ~ 4.6 kHz` 耳廓共振早到达簇将舞台推至身前，配合 `145% ~ 188%` 线阵展宽与 `145 Hz` 侧声道低频锁中 |
| **低音体感与清晰度** | 粗暴拉高全低频导致浑浊轰头、掩蔽人声 | **线阵主扩 PA 5 段物理塑形**：`40 Hz` 次声波保护 + **`66 Hz` 双 18 寸超低音音墙**（`+2.5 ~ +8.0 dB`）+ **`265 Hz` 浑浊去闷凹槽**（`-1.6 ~ -3.2 dB`）+ `3150 Hz` 号角人声穿透 + 自动防削波预衰减 |
| **人声保真度** | 干声与混响等比例混送，副歌一炸主唱立刻变远变糊 | **差异化 M/S 场馆发送矩阵**：按 `0.56 × Mid + 1.22 × Side` 比例并经 `200 Hz ~ 4600 Hz` 带限送入空间声场，守住中央主唱清晰度同时撑开乐器与伴奏包裹感 |
| **空间反射与尾音质感** | 静态白噪尾音发“滋滋”毛刺，切换 `44.1k / 48k / 96kHz` 响度漂移 | **`c = 343 m/s` 真实看台立体声交叉回声（Slapback）**（`210 ~ 2950 Hz` 混凝土塑形）+ 几何声程早期反射簇 + 双极点渐进空气高频阻尼 + **Parseval L2 跨采样率恒定校准场馆卷积**（`ConvolverNode.normalize = false`） |
| **听众席位空间纵深** | 仅有一个粗糙的干湿比推子，缺乏真实空间距离感 | **连续席位透视（`前排 VIP` ↔ `内场黄金位` ↔ `山顶看台`）**：单一推子同步联动舞台直达米数、传播附加预延迟、看台回声时延、干湿比与 `9000 Hz` ISO 9613-1 远距空气高频吸声 |
| **现场观众氛围** | 死板循环的静态录音/白噪，安静前奏喧宾夺主、循环接缝咔哒响 | **14 秒四共振峰（`440 / 980 / 1850 / 2900 Hz`）+ 1650 个远景掌声微瞬态**无缝双耳声浪；由音乐前级零反馈 RMS 驱动，安静前奏自动收敛（`0.78×`）、副歌高潮自然沸腾（最高 `1.54×`）、暂停即平滑静默 |
| **A/B 原声对比可靠性** | 关闭音效后依然经过滤波链，残留隐性相位染色或电平差 | **并行纯导线 True Bypass**：关闭或按住 `B` 键瞬时切换至并行直通纯导线，实现 **100% 零相位染色、零损耗** 原声盲听对比 |

---

## 五级物理声学信号链架构

实时处理器（`LiveConcertProcessor`）与离线渲染器（`renderConcertOffline`）严格共用同一套 5 级物理声学拓扑图：

```mermaid
flowchart LR
    IN["干声输入"] --> RMS["前级位透明 RMS 采样"]
    RMS -->|"关闭 / B 键盲听"| BYPASS["并行纯导线 100% 零相位直通"]
    RMS -->|"开启现场声场"| S1["一级 · 线阵 PA 与 66Hz 超低音音墙"]

    subgraph STAGE["二级 · M/S 脱箱前置舞台"]
        S2A["13.5/13.82ms 耳廓早到达 + 145Hz 锁中展宽"]
        S2B["0.56×Mid + 1.22×Side 差异化发送"]
    end

    S1 --> S2A
    S1 --> S2B

    subgraph VENUE["三级 & 四级 · 343m/s 物理场馆声场"]
        S3A["看台交叉回声 Slapback (210~2950Hz)"]
        S3B["席位预延迟 + Parseval L2 场馆卷积"]
    end

    S2B --> S3A
    S2B --> S3B

    S2A --> BUS["声场汇流总线"]
    S3A --> BUS
    S3B --> BUS

    RMS -.->|"副歌能量 0.78×~1.54× 沸腾"| S5["五级 · 14s 四共振峰万人声浪"]
    S5 --> LIM["透明安全软限幅 (-1.5dB / 10:1)"]
    BUS --> LIM

    LIM --> OUT["立体声现场输出 / 24-bit WAV"]
    BYPASS --> OUT
```

### 各级核心物理参数拆解

1. **第一级 · 大型线阵主扩 PA 与双 18 寸超低音音墙**
   - 自动防削波内部预衰减（`-1.2 dB ~ -4.8 dB`），确保热门响度母带依然拳拳到肉不顶爆限幅器；
   - `40 Hz`（`Q = 0.707`）次声波保护高通 → `66 Hz`（`Q = 0.88`，`+2.5 ~ +8.0 dB`）双 18 寸胸腔超低音音墙 → `265 Hz`（`Q = 1.15`，`-1.6 ~ -3.2 dB`）去闷凹槽 → `3150 Hz`（`Q = 0.95`，`+1.2 ~ +2.8 dB`）线阵号角人声穿透 → `9000 Hz`（`0 ~ -3.4 dB`）ISO 9613-1 远距离空气高频吸声。
2. **第二级 · M/S 双耳脱箱前置舞台与人声保真发送矩阵**
   - 实时解算 `Mid = 0.5×(L+R)` 与 `Side = 0.5×(L-R)`；
   - 侧声道展宽至 `145% ~ 188%`，同时以 `145 Hz` 低架反向补偿锁紧中央低频；
   - 中置信号旁路分出 `13.5 ms (L) / 13.82 ms (R)` 双耳微差早到达簇（经 `1.6 kHz ~ 4.6 kHz` 耳廓带通滤波），把主唱与舞台立体推离颅内；
   - 场馆发送矩阵采用 `0.56 × Mid + 1.22 × Side` 并经 `200 Hz ~ 4600 Hz` 带限，确保大混响下主唱咬字依旧清晰贴耳。
3. **第三级 · 343 m/s 看台交叉回声（Slapback）与 Parseval L2 物理场馆卷积**
   - **看台交叉回声网络**：左声道延迟经 `210 ~ 2950 Hz` 混凝土频响塑形后弹回右耳，右声道弹回左耳，并配置 `0.15 ~ 0.26` 交叉反馈，真实再现军鼓撞击对面看台弹回的立体声空气波前；
   - **物理场馆立体声脉冲卷积**：按 `c = 343 m/s` 物理声程构建正负交替极性早期反射簇与双极点渐进空气阻尼长尾，执行严格零预延迟窗、去直流、安全峰值封顶（`≤ 0.85`）与 **Parseval L2 跨采样率恒定校准**（`targetL2 = targetL2At48k × √(48000 / sampleRate)`，配合 `ConvolverNode.normalize = false`），在 `44.1 kHz / 48 kHz / 96 kHz / 192 kHz` 下湿声能量恒定一致；切换场馆时自动 `18 ms` 微淡出无缝替换 IR，零咔哒爆音。
4. **第四级 · 听众席位连续空间透视（`seatDistance: 0..1`）**
   - 连续覆盖 `前排 VIP` → `内场前区` → `内场黄金位` → `看台前排` → `山顶看台` 五大听音区段，同步驱动舞台直达距离（米）、额外传播预延迟、看台回声时延、干湿混响比例、线阵号角衰减与 `9000 Hz` 空气吸声。
5. **第五级 · 14 秒四共振峰音乐联动「万人现场声浪」与安全软限幅**
   - 离线/时间分片合成 `14.0 s` 立体声无缝循环声浪（采样率封顶 `32 kHz` 节约算力，等功率 `0.45 s` 交叉淡化消除接缝），由 `440 / 980 / 1850 / 2900 Hz` 四段左右微错频（`0.985× / 1.016×`）人声共振峰叠加 `1650` 个含双耳到达时间差（ITD）的远景掌声微瞬态构成；
   - 由声浪上游的位透明 `AnalyserNode` 采样前级干声 RMS（杜绝声浪自我反馈循环），将 `-34 dBFS ~ -9 dBFS` 音乐动态经非对称包络（起音 `τ = 0.42 s`，释音 `τ = 1.08 s`）映射为 `0.78× ~ 1.54×` 实时沸腾增益；
   - 末尾串联透明安全软限幅器（阈值 `-1.5 dB`、软拐点 `8 dB`、压缩比 `10:1`、起音 `3 ms`、释音 `140 ms`），大动态下零炸音。

---

## 三大场馆声学参数一览

| 场馆预设（`venue`） | 建筑规模 | 基准预延迟（+席位附加） | 看台交叉回声（参考席位 L / R） | 混响衰减时长 | 早反射抽头数（声程窗） | 尾音空气高频阻尼 | 舞台距离跨度 | 副歌最大沸腾 | 推荐适用曲风 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`livehouse`**<br>Livehouse 前排 | 600 人近场砖墙 / 钢架 | `14 ms`<br>（`+0 ~ 10 ms`） | `46 ms / 58 ms`<br>交叉反馈 `0.17` | **`1.42 s`** | **`12` 抽头**<br>（`16.2 ~ 53.6 ms`） | `5200 → 1650 Hz` | `4 ~ 18 m` | `1.42×` | 摇滚、独立乐队、朋克、Hip-Hop、Live 核嗓 |
| **`arena`**<br>万人体育馆 *（推荐）* | 1.8 万人圆形封闭穹顶 | `28 ms`<br>（`+0 ~ 18 ms`） | `96 ms / 114 ms`<br>交叉反馈 `0.21` | **`3.05 s`** | **`15` 抽头**<br>（`32.4 ~ 97.4 ms`） | `4600 → 1050 Hz` | `12 ~ 62 m` | `1.48×` | 华语 / 欧美流行演唱会、抒情金曲、R&B、全能通用 |
| **`stadium`**<br>露天体育场 | 6 万人露天巡演大碗 | `42 ms`<br>（`+0 ~ 24 ms`） | `138 ms / 164 ms`<br>交叉反馈 `0.24` | **`3.90 s`** | **`15` 抽头**<br>（`48.6 ~ 155.4 ms`） | `2500 → 880 Hz` | `22 ~ 118 m` | `1.54×` | 万人巡演、电音节 EDM、大合唱安可、史诗交响摇滚 |

> 注：参考席位为默认推荐的「内场黄金位」（`seatDistance = 0.38`）；拖动席位推子时，看台交叉回声时延、附加预延迟、舞台距离与空气吸声将按物理比例连续平滑变化。

---

## 快速体验与三行代码接入指南

### 方式一：零安装双击即开交互工作台

无需安装 Node.js、无需构建工具、无需联网加载任何外部 CDN：

- **在线直达体验**：直接访问 GitHub Pages 演示页 👉 [https://scaiom.github.io/LiveConcertEngine/](https://scaiom.github.io/LiveConcertEngine/)
- **本地离线秒开**：克隆或下载本仓库后，直接用现代浏览器双击打开仓库根目录下的 **`index.html`**（100% 单文件纯离线自包含，`file:///` 协议下零跨域报错）。

工作台内置完整特性：
1. **双音源即开即听**：支持拖入或选择任意本地 `MP3 / FLAC / WAV / M4A / OGG` 音频；即使手头没有歌曲文件，点击 **「▶ 播放内置现场试音 Loop」** 即可播放内置 16 秒离线合成试音曲目（主歌 `-23.7 dBFS` → 副歌 `-16.5 dBFS` 能量爆发），一秒听清 `66 Hz` 胸腔音墙、军鼓撞击看台弹回的 `96 / 114 ms` 交叉回声与副歌万人声浪沸腾。
2. **交互式场馆声学俯视图 & 60fps 频谱画布**：可直接在俯视图中上下拖拽听众光点改变席位，实时绘制直达声波与看台交叉反射路径，并同步读出舞台米数、预延迟、看台回声与 `9 kHz` 空气衰减；频谱画布同步叠加 Stage-1 PA 物理频响解析曲线与副歌万人声浪沸腾条。
3. **快捷盲听与一键离线导出**：
   - 按住 **`B` 键**（或按住 / 锁定界面 A/B 按钮）：瞬时切回并行纯导线 **100% 零相位原声盲听对比**；
   - **`Space` 键** 播放 / 暂停，**`1 / 2 / 3` 键** 一键切换三大场馆，支持深色（舞台 FOH 黑曜石）/ 浅色（声学白昼）主题切换；
   - 导入本地音频后，点击 **「导出演唱会版 WAV (24-bit)」** 即可通过 `OfflineAudioContext` 在数秒内离线渲染整首歌并下载 24-bit（或 16-bit）立体声演唱会版 `.wav`（自动保留曲尾场馆自然混响余韵）。

---

### 方式二：TypeScript / JavaScript SDK 接入示例

本引擎包名为 `live-concert-audio-engine`，零运行时依赖，可直接克隆引用 `./src/index.ts` 或作为 ESM 模块集成到任何 Web / Electron / Tauri 音频播放器中。

#### 1. 三行核心代码接入 `<audio>` 元素

```ts
import { LiveConcertProcessor } from './src/index.ts';

const audioEl = document.querySelector('audio')!;
const ctx = new AudioContext();

// 1) 创建五级物理声学处理器（默认推荐「万人体育馆 · 内场黄金位」）
const concert = new LiveConcertProcessor(ctx, { enabled: true, venue: 'arena' });
// 2) 接入 <audio>（自动同步 play/pause/ended 驱动万人声浪启停）并连至扬声器输出
concert.connectMediaElement(audioEl).connect(ctx.destination);
```

#### 2. 接入任意 Web Audio 节点图、动态调参与实时遥测

```ts
import { LiveConcertProcessor } from './src/index.ts';

const ctx = new AudioContext();
const concert = new LiveConcertProcessor(ctx, {
  enabled: true,
  venue: 'arena',
  presence: 0.62,
  bassPunch: 0.58,
  seatDistance: 0.38,
  crowdLevel: 0.2,
});

// 串联任意上游 AudioNode（如均衡器、解码源节点）并输出至 ctx.destination
concert.connectSourceNode(upstreamGainNode).connect(ctx.destination);
concert.setPlayingState(true);

// 18ms 微淡出无咔哒声切换至露天体育场
concert.setVenue('stadium');

// 平滑调整四大声学推子（内部基于 setTargetAtTime 防拉链噪声）
concert.updateSettings({
  presence: 0.72,
  bassPunch: 0.65,
  seatDistance: 0.5,
  crowdLevel: 0.26,
});

// A/B 原声盲听（true = 并行纯导线 100% 零相位直通，不破坏已调参数）
concert.setBypassed(true);
concert.setBypassed(false);

// 读取 60fps UI 遥测快照（输入/输出 dBFS、副歌沸腾倍率、当前物理参数）
const telemetry = concert.getRealtimeTelemetry();
console.log(telemetry.inputDbfs, telemetry.outputDbfs, telemetry.crowdSurgeMultiplier);

// 销毁组件时释放全部节点与定时器
concert.dispose();
```

#### 3. 离线极速渲染并导出 24-bit 高保真演唱会版 WAV

```ts
import {
  renderConcertOffline,
  encodeAudioBufferToWavBlob,
  buildConcertWavFilename,
} from './src/index.ts';

// 1) 使用原生 OfflineAudioContext 离线渲染完整五级现场声场（含预计算副歌万人声浪自动化与曲尾自然余韵）
const liveBuffer = await renderConcertOffline(
  sourceAudioBuffer,
  {
    enabled: true,
    venue: 'arena',
    presence: 0.68,
    bassPunch: 0.62,
    seatDistance: 0.38,
    crowdLevel: 0.22,
  },
  {
    onProgress: (progress) => console.log(`离线渲染进度：${Math.round(progress * 100)}%`),
  }
);

// 2) 零依赖编码为 24-bit 录音室级立体声 WAV（内置透明软拐点防削波 + TPDF 抖动，亦支持 16 / 32-bit Float）
const wavBlob = encodeAudioBufferToWavBlob(liveBuffer, { bitDepth: 24 });
const filename = buildConcertWavFilename('晴天.flac', '万人体育馆', 24);

// 3) 触发浏览器下载
const url = URL.createObjectURL(wavBlob);
const link = Object.assign(document.createElement('a'), { href: url, download: filename });
link.click();
URL.revokeObjectURL(url);
```

---

## SDK 核心 API 速查

| 模块 | 核心导出符号 | 说明 |
| :--- | :--- | :--- |
| **实时与离线音频图**<br>`src/concertAudioGraph.ts` | `LiveConcertProcessor`<br>`renderConcertOffline`<br>`computeOfflineCrowdAutomationCurve` | 即插即用 5 级 Web Audio 处理器（含 `input` / `output` / `analyser` 端口、`prewarmVenue`、`getRealtimeTelemetry`、`dispose`）与原生 `OfflineAudioContext` 离线全曲渲染器 |
| **物理声学与合成引擎**<br>`src/concertEngine.ts` | `CONCERT_VENUES` / `CONCERT_MODE_DEFAULTS`<br>`solveConcertAcousticParams`（别名 `computeConcertDspParams`）<br>`computeConcertPaResponseDb`<br>`synthesizeConcertVenueImpulseSamples` / `synthesizeConcertVenueImpulseAsync`<br>`synthesizeStadiumCrowdSamples` / `synthesizeStadiumCrowdSamplesAsync`<br>`computeReactiveCrowdGain` / `stepConcertCrowdEnvelope` | 纯 TypeScript 零 DOM 依赖，支持在浏览器与 Node.js 中直接执行声学参数求解、PA 频响曲线计算、跨采样率 Parseval L2 场馆 IR 合成与 14 秒四共振峰声浪合成 |
| **零依赖 WAV 编解码**<br>`src/wavExporter.ts` | `encodeAudioBufferToWavBlob`<br>`encodeAudioBufferToWavBuffer`<br>`encodePcmChannelsToWavBuffer`<br>`parseWavHeader` / `decodeWavBufferToChannels`<br>`softLimitWavSample` / `buildConcertWavFilename` | 支持 `16-bit PCM`、`24-bit PCM`（默认录音室高保真）与 `32-bit IEEE Float`，内置 `|x| > 0.99` 透明软拐点防削波保护与 TPDF 三角分布微抖动 |

### 仓库目录结构

```text
LiveConcertEngine/
├── index.html                   # 零外链纯离线交互试听与 24-bit WAV 导出工作台（双击即开 / GitHub Pages）
├── src/
│   ├── index.ts                 # SDK 统一导出入口与完整 TypeScript 类型定义
│   ├── concertEngine.ts         # 五级物理声学参数求解器、Parseval L2 场馆 IR 与 14s 万人声浪合成器
│   ├── concertAudioGraph.ts     # LiveConcertProcessor 实时处理器与 renderConcertOffline 离线渲染器
│   └── wavExporter.ts           # 零依赖 16 / 24 / 32-bit Float WAV 无损编码与解析器
├── tests/
│   └── concertEngine.test.ts    # 16 组零外部依赖硬核自执行物理声学与编解码单元测试
├── package.json
├── tsconfig.json
├── LICENSE                      # MIT License
└── README.md
```

---

## 开源声学致敬与自研说明

本项目的五级物理声学建模思想诚挚致敬以下三大经典开源空间音频项目：

- **[kcat/openal-soft](https://github.com/kcat/openal-soft)**：借鉴其 EFX `AL_EFFECT_EAXREVERB` 中 Arena / Auditorium 圆形穹顶漫反射衰减时间结构与早晚反射能量分配理念；
- **[Google resonance-audio](https://github.com/resonance-audio/resonance-audio-web-sdk)**：借鉴其基于真实空气声速 `c = 343 m/s` 的几何声程早期反射建模与 ISO 9613-1 远距离空气高频吸声衰减思路；
- **[michaelwillis/dragonfly-reverb](https://github.com/michaelwillis/dragonfly-reverb)**：借鉴其 M/S 中侧分离、保人声清晰度与宽广立体声漫反射场馆发送矩阵设计。

**独立自研声明**：本项目不依赖上述项目的二进制产物或代码库，亦不携带任何外部音频采样文件或第三方运行时依赖（`dependencies: {}`）。仓库内所有场馆脉冲响应（IR）、14 秒四共振峰万人声浪、五级 Web Audio 实时/离线信号链与 WAV 编码器，均由本项目 100% 纯代码数学建模自研合成与动态混音实现。

---

## 运行测试与开源协议

### 运行全量单元测试

需 **Node.js ≥ 22.6.0**（直接利用 Node 原生 `--experimental-strip-types` 运行 TypeScript 测试，**无需执行 `npm install`**）：

```bash
git clone https://github.com/Scaiom/LiveConcertEngine.git
cd LiveConcertEngine
npm test
```

或直接执行：

```bash
node --experimental-strip-types tests/concertEngine.test.ts
```

内置 **16 组自执行单元测试** 全面覆盖：
- 关闭与 A/B 盲听旁路严格 100% 零相位染色直通校验；
- 第一级线阵 PA（`40 / 66 / 265 / 3150 / 9000 Hz`）解析频响单调物理规律与自动防削波预衰减；
- 第二级 M/S 舞台展宽、`145 Hz` 低频锁中、耳廓早到达与 `0.56M + 1.22S` 差异化发送矩阵；
- 第三/四级 `343 m/s` 看台交叉回声与听众席位连续空间透视；
- 三大场馆脉冲响应（IR）零 NaN、零预延迟窗、去直流、峰值护顶、跨 `44.1k ~ 192 kHz` Parseval L2 恒定精度与同步/异步逐采样确定性一致；
- 14 秒四共振峰万人声浪无缝循环接缝、双耳去相关、DFT 四共振峰频谱能量集中度、副歌 RMS 非对称包络与离线自动化曲线；
- 16-bit / 24-bit PCM 与 32-bit IEEE Float WAV RIFF 头结构、TPDF 抖动、透明软拐点防削波保护与采样往返精度；
- `LiveConcertProcessor` 完整 Web Audio 子图生命周期、换场馆 IR、实时遥测与资源释放。

### 开源协议

本项目基于 **[MIT License](./LICENSE)** 开源，欢迎自由使用、二次开发、集成至各类 Web / Electron / Tauri 音乐与播客应用。
