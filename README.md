# 演唱会现场声场引擎 (LiveConcertEngine v2.0)

> **零依赖、纯原生 Web Audio API 实现的七级全通扩散 BRIR 物理与心理声学演唱会模拟引擎**——内置 **三大场馆 62 真实分区 2D 建筑选座测距系统**、**三档现场听感风格**（`IMAX 大电影` / `观众席直拍` / `经典原版`）、**最远端看台五大真实现场扩声支柱** 与 **4 层声带谐波真实人声万人声浪**，附带双击即开的零构建中文交互试听与 24-bit WAV 离线渲染工作台。

[在线试听工作台（GitHub Pages）](https://scaiom.github.io/LiveConcertEngine/) · [七级物理声学架构](#七级全通扩散-brir-物理声学架构) · [最远端五大声学支柱](#最远端看台五大真实现场扩声支柱) · [三大场馆与 62 分区选座](#三大场馆与-62-分区-2d-建筑选座系统) · [三档现场听感风格](#三档现场听感风格) · [4 层声带谐波人声声浪](#4-层声带谐波真实人声万人声浪) · [SDK 快速上手](#typescript--javascript-sdk-快速上手) · [工作台使用指南](#indexhtml-零构建交互工作台使用指南)

---

## 为什么普通混响不像真演唱会？

传统播放器自带的“演唱会 / 大厅”音效，往往只是给立体声原曲叠加一层静态白噪混响，结果总是**人声发虚、低频轰头、高频刺耳、像躲在澡堂里听外放**；而切到“远距离/山顶位”时，往往只是简单把高频切闷或拉大混响，听起来依然像“戴着降噪耳机听加了回音的近讲 MP3”。

真正的万人演唱会现场听感，来自**大型吊挂线阵 PA 扩声与双 18 寸地波阵列、全频相位一致的 M/S 舞台与哈斯 3D 双耳定位、3 阶互质全通扩散的 2D 射线早反射与巨碗波浪回音、最远端看台独有的声像收束与双波前大气透视，以及随副歌爆发呼吸的真实人声声浪**的物理耦合。`LiveConcertEngine v2.0` 从第一性原理将其重构为纯原生 Web Audio 七级声学引擎：

| 听感维度 | 传统播放器混响 | LiveConcertEngine v2.0 七级全通扩散物理链路 |
| :--- | :--- | :--- |
| **直达人声与相位纯净度** | 分频撕裂或 0ms 矩阵混叠导致“塑料管”梳状滤波 | **全频相位一致直达核心**（零 85Hz 分频撕裂、零 3ms 地板梳状反射、零空心耳廓染色）+ `13.50 / 13.82 ms` 脱箱早到达空气簇 |
| **2D 建筑选座与双耳转向** | 仅有单维干湿推子，毫无方位与墙体边界感知 | **62 个无重叠建筑分区 2D 几何测距** + 真实座椅朝向 3D 方位角（`[-62°..+62°]`）+ **Woodworth 球头 ITD / 哈斯优先领前（`0~1.45 ms`）** + 等功率 ILD + `2.4 kHz` 轻柔头影 |
| **最远端高台真实感** | 简单拉大混响糊成一团，依然残留贴麦近讲感 | **最远端五大声学支柱（`d ≤ 0.55` 锁定，`d > 0.55 → 1.0` 激活）**：远景舞台收束 vs 360° 巨碗反差、脱贴麦近讲与百米 ISO 9613 高频吸收、Oculus+主扩双波前融合、可听看台人声回响、高台下方升腾声浪 |
| **空间反射与巨碗回音** | 生硬乒乓数字延迟、KTV 感重、切换采样率响度漂移 | **3 阶互质全通扩散器** 柔化 2D 四边界射线早反射、看台交叉回声与 **SoFi 三层巨碗波浪回音（`115~255 ms`）** + **Parseval L2 跨采样率恒定场馆卷积**（`normalize = false`） |
| **听感风格与清透度** | 固定单一预设，副歌一炸主唱瞬间被长混响淹没 | **三档风格实时无爆音切换**：`IMAX 大电影`（双包络瞬态差分混响/回声闪避 + 句尾星空绽放）、`观众席直拍`（真实脱近讲看台回音）、`经典原版`（均衡耐听） |
| **万人现场观众声浪** | 静态粉红噪音“沙沙风声”，安静前奏喧宾夺主 | **4 层声带谐波真实人声声浪**（`<520 Hz` 极低厅堂暖底 + 7 阶声带谐波欢呼 + 双掌节奏拍手 + 克制哨声），由混响上游纯干声 RMS 驱动，前奏收敛至 `0.17×`、副歌 Drop 爆发至 `2.40×` |
| **A/B 盲听对比** | 关音效后仍经滤波链，残留隐性相位/电平差 | **并行零相位纯导线 True Bypass**，按住 `B` 键瞬切 100% 原声直通，零染色、零损耗 |

---

## 七级全通扩散 BRIR 物理声学架构

实时处理器（`LiveConcertProcessor` / `ConcertWebAudioSubgraph`）与离线渲染器（`renderConcertOffline`）严格共用同一套 7 级全通扩散 Web Audio 拓扑图（所有 `lowpass` / `highpass` 严格遵守 W3C Web Audio `Q = 0 dB` 巴特沃斯平直滚降规范，杜绝滤波谐振峰）：

```mermaid
flowchart LR
    IN["立体声干声输入"] -->|"关闭 / B 键盲听"| BYPASS["Stage 0 · 并行纯导线 100% 零相位直通"]
    IN -->|"开启现场声场"| DRY["混响上游干声侧链 RMS 探测"]
    DRY --> S1["Stage 1 · 线阵 PA / Oculus 补声环 / ISO 9613 吸收 / 偏轴 LPF / 温润饱和"]

    subgraph DIRECT["Stage 2 · 全频相位一致 M/S 舞台与哈斯 3D 双耳定位"]
        S2A["Mid 直达 + 动态 Pinna 双波前融合 (frontPinnaHp/Lp)"]
        S2B["Side 145Hz 锁中 + 舞台宽窄透视 (VIP 展宽 / 远景收束)"]
        S2C["Woodworth ITD + 哈斯领前 + 2.4kHz 轻柔头影 + 等功率 ILD"]
        S2A --> S2C
        S2B --> S2C
    end

    S1 --> S2A
    S1 --> S2B
    S1 --> SEND["Dragonfly 差异化 M/S 场馆发送矩阵"]

    subgraph SPACE["Stage 3 & 4 · 全通扩散空间反射、巨碗回音与卷积"]
        S3["Stage 3 · 2D 射线追踪 4 边界早反射 -> 3 阶互质全通扩散"]
        S4A["Stage 4A · 3 阶全通看台回声 + SoFi 三层巨碗波浪回音 (115~255ms)"]
        S4B["Stage 4B · 席位预延迟 + Parseval L2 场馆卷积 (normalize=false)"]
        DUCK["IMAX 双包络瞬态差分闪避器 (混响 & 回声)"]
        S4A --> DUCK
        S4B --> DUCK
    end

    SEND --> S3
    SEND --> S4A
    SEND --> S4B

    S2C --> BUS["声场汇流总线"]
    S3 --> BUS
    DUCK --> BUS

    DRY -.->|"无混响自激侧链"| DUCK
    DRY -.->|"前奏 0.17× <-> 副歌 2.40×"| S5["Stage 5 · 三场馆定制 4 层声带谐波人声声浪 + 2D 高度空间化"]
    BUS --> LIM["透明安全软限幅 (-1.5dB / 10:1)"]
    S5 --> LIM
    LIM --> OUT["立体声现场输出 / 24-bit WAV"]
    BYPASS --> OUT
```

### 七级核心链路一览

1. **Stage 0 · 并行纯导线 True Bypass**：关闭模式或按住 `B` 键时 100% 切换至零滤波纯导线支路，零相位染色、零电平漂移。
2. **Stage 1 · 线阵主扩 PA、Oculus 补声环与远场大气塑形**：
   - 场馆定制次声保护（`32~38 Hz`）+ 双 18 寸超低音地波阵列（随距离由前排胸腔冲击平滑演变为深潜地波：`58→55 Hz` Livehouse / `56→52 Hz` 体育馆 / `48→43 Hz` SoFi）；
   - 近场 `115 Hz` 胸腔弹性 / 远场 `185~195 Hz` 脱近讲削减 + `310~335 Hz` 外科级去箱体浑浊凹槽；
   - 线阵压缩号角穿透 + 体育馆/SoFi 顶棚 **Oculus / Canopy Delay-Ring（`4.2~4.8 kHz`）高空人声清晰补声** + `10.5 kHz` 电容空气光泽 / ISO 9613-1 空气吸声 + 动态偏轴 LPF + 单位斜率 `tanh(k·x)/k` 功放温润饱和。
3. **Stage 2 · 全频相位一致 M/S 直达舞台、双波前耦合与哈斯 3D 双耳转向**：
   - `145 Hz` Side 低架锁紧中央低频，消除低音发散；
   - 动态绑定 `frontPinnaHp / frontPinnaLp` 的早到达簇：前中场保持 `13.50 / 13.82 ms`（`1.6~4.6 kHz`）脱箱前置；进入最远端平滑过渡为双波前融合耦合；
   - 结合 2D 选座真实座椅朝向角，以 **Woodworth 球头 ITD + PA 波前差（`0~1.45 ms` 哈斯优先领前）+ 等功率宽带 ILD（最大 `4.2 dB`，`L² + R² = 2.0`）+ `2.4 kHz` 轻柔对耳头影 + `≥16.2 kHz` 开放颅骨 LPF** 实现自然无“聋耳感”的 3D 舞台方位定位。
4. **Stage 3 · 2D 实时射线追踪 4 边界早反射 + 3 阶互质全通扩散**：
   - 按空气声速 `c = 343 m/s` 实时发射 2D 射线追踪座位到**左翼墙、右翼墙、后侧/对岸看台、顶棚/天幕**的物理距离，生成带 `0.42 ms` 对耳 ITD 的双耳边界反射，并经 **3 阶互质全通扩散器**（`L: 347/941/2381 Hz`，`R: 389/1063/2617 Hz`）柔化为天鹅绒般建筑声场边界。
5. **Stage 4A · 3 阶全通看台交叉回声 + SoFi 三层巨碗波浪回音**：
   - 看台交叉回声与 **SoFi 专属三层巨碗回音网络**（Tap1 Oculus 延音塔 `115~158 ms`、Tap2 对岸看台交叉再生 `160~214 ms`、Tap3 远端端区/58m 天幕 `208~256 ms`）均串联 **3 阶互质全通扩散器**，呈现宽阔波浪状声场回荡而非生硬 KTV 乒乓延迟。
6. **Stage 4B · Parseval L2 跨采样率恒定场馆卷积 + IMAX 双包络闪避器**：
   - 按场馆 × 风格动态合成双声道立体声物理 IR（含几何早反射簇、穹顶共鸣/SoFi 天幕反射团、双极点空气衰减尾音），经去直流、峰值封顶（`≤ 0.85`）与 **Parseval L2 跨采样率恒定校准**（`targetL2 = targetL2At48k × √(48000 / sampleRate)`，严格 `ConvolverNode.normalize = false`），确保 `44.1 / 48 / 96 / 192 kHz` 响度零漂移；
   - `IMAX 大电影` 风格激活混响上游纯干声侧链驱动的**双包络瞬态差分闪避器（`stepConcertReverbDucker`）**，字头瞬态干净闪避、副歌自然托举、句尾换气星空绽放。
7. **Stage 5 · 4 层声带谐波真实人声万人声浪 + 2D 高度空间化 + 安全软限幅**：
   - 三大场馆各自独立合成 14 秒无缝循环人声声浪母带，按席位高度动态调节高低通、立体声宽度与声像偏置，末端汇总进 `-1.5 dB / 10:1` 透明安全软限幅器。

---

## 最远端看台五大真实现场扩声支柱

为了彻底解决“拉到最远高台（如 SoFi `528` 区、体育馆 `306` 区）仍像近讲贴耳录音”的行业顽疾，v2.0 引入了严格由平滑分段函数 `farZone = smoothstep(0.55, 1.0, seatDistance)` 门控的 **`applyFarFieldConcertAcoustics` 最远端五大声学支柱**：

> **前中场零回归铁律**：所有 `seatDistance ≤ 0.55` 的 VIP 内场与中前看台 `farZone === 0`（数值与一阶导数均为 0），**100.000% 锁定不动**；仅当座位推进至 `0.55 < d ≤ 1.0` 时，五大物理声学机制平滑渐入：

1. **支柱一 · 远景声像收束 vs 360° 巨碗空间反差**
   - 物理上站在百米外眺望舞台，舞台视角自然变窄：直达声 `sideWidth` 从前排宽幕（`1.85~1.90`）平滑收束至 **`0.58~0.68`**（SoFi）/ **`0.69~0.77`**（体育馆）/ **`0.83~0.89`**（Livehouse）；
   - 与此同时，场馆空间发送 `venueSendSideGain` 反向拓宽至 **`1.49~1.64`**、`venueSendMidGain` 提升至 **`0.86~1.02`**，形成“远方聚光舞台凝聚在前 + 巨大建筑穹顶 360° 环抱双耳”的极致纵深反差。
2. **支柱二 · 脱贴麦近讲 + 线阵号角投射 + ISO 9613-1 百米高频空气吸收**
   - 在 `185~195 Hz` 精准剥离录音室近讲温热感（`-1.60 ~ -3.35 dB`），配合 `44~54.5 Hz` 深潜体育场低频地波补强与线阵压缩号角投射；
   - 依据 **ISO 9613-1** 大气声学衰减规律，在 `9.6~10.5 kHz` 施加 `-3.2 ~ -6.2 dB` 远距空气吸收，并将偏轴低通 `offAxisLpHz` 柔和收束至 **`8.6~13.1 kHz`**，呈现真实百米夜空空气透视而非刺耳近场齿音。
3. **支柱三 · Oculus / 延音塔补声环 + 主扩双波前融合耦合**
   - 动态将 Stage 2 `frontPinnaHp / frontPinnaLp` 滤波窗由近场 `1600~4600 Hz` 拓宽迁移至 **`580~3900 Hz`**，延迟扩展至 **`14.6~26.2 ms`** 非对称到达，增益提升至 `0.22~0.30`，真实还原高空补声塔与远方主线阵双波前叠加的微距立体空气厚度。
4. **支柱四 · 3 阶全通扩散可听对岸看台/巨碗人声回响**
   - 借助 `farEchoEnv = farZone × (2 - farZone)` 平滑包络，将看台交叉回声与 SoFi 三层巨碗回音在 `400~2200 Hz` 防浑浊人声黄金频段内精准抬升至可听范围（约 `-13.5 ~ -17.5 dB`），同时按几何比例克制卷积尾音湿声（`reverbWetScale`），既能清清楚楚听见对岸看台传回的宏大人声回荡，又绝不把歌词糊成泥潭。
5. **支柱五 · 高空看台下方 360° 升腾万人声浪包裹**
   - 坐上 500 层 / 300 层山顶看台时，数万名观众位于脚下与四周：自动提升声浪高度增益倍率（`elevationGainScale → 1.10~1.28`）并将声浪低通温和柔化至 `2180~2740 Hz`，还原热浪自下而上涌向高空的宏大现场氛围。

---

## 三大场馆与 62 分区 2D 建筑选座系统

`src/seatGeometry.ts` 以纯确定性解析几何构建了 **三大场馆共 62 个无重叠编号建筑分区**，实时解算舞台距离、物理声程、4 边界射线距离、顶棚高度与面向舞台的 3D 双耳方位角（严格关于中轴 `seatX = 0` 反对称）：

| 场馆预设（`venue`） | 建筑规模与舞台结构 | 2D 真实分区（共 62 区） | 基准预延迟（+席位附加） | 混响衰减时长 | 超低音地波频点 | 舞台距离跨度 | 副歌最大沸腾 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`livehouse`**<br>Livehouse 近场 | 650 人砖墙钢架俱乐部（18×26×7.5m）<br>宽舞台 + 双 18 寸低音箱阵列 + 2F U 型环廊 | **8 分区**：`VIP 前排` / `核心池` / `左吧台` / `右卡座` / `FOH 控台` / `2F 左·中·右环廊` | `10 ms`<br>（`+0 ~ 6 ms`） | **`0.92 s`** | `58 → 55 Hz` | `3.5 ~ 19 m` | `1.92×` |
| **`arena`**<br>万人室内体育馆 | 1.8 万人圆形封闭穹顶（110×145×34m）<br>一体延伸宽 T 台 + FOH 控台 + 双层马蹄看台 | **27 分区**：内场 VIP `F1..F7`（7区）+ 1F 黄金看台 `101..109`（9区）+ 2F 穹顶全景 `301..311`（11区） | `14 ms`<br>（`+0 ~ 14 ms`） | **`2.90 s`** | `56 → 52 Hz` | `9 ~ 66 m` | `2.05×` |
| **`stadium`**<br>SoFi 万人体育场 | 7 万人 ETFE 天幕巨碗（265×210×58m）<br>泰勒 *The Eras Tour* 弧形主舞台 + 长跑道 + 中央钻石舞台 + T 型前沿 + Oculus 补声环 | **27 分区**：内场 VIP `A1/A2/B1/B2/C1/C2`（6区，含 Row 1 前沿）+ 100 层 `108..134`（7区）+ 200 层 `208..246`（7区）+ 500 层高空天幕 `508..546`（7区） | `18 ms`<br>（`+0 ~ 20 ms`） | **`4.55 s`** | `48 → 43 Hz` | `14 ~ 122 m` | `2.15×` |

---

## 三档现场听感风格

所有场馆与 62 个座位均支持实时无爆音切换三档声学母带风格（`profile`）：

| 风格 ID | 中文名称 | 声学核心特性 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **`imax-film`** | **IMAX 大电影** | 官方演唱会大电影 / Blu-ray Live 母带质感：启用 **双包络瞬态差分混响/回声闪避器**（快包络 25ms 捕捉字头/军鼓瞬态执行 `-2.0..-3.2 dB` 闪避，慢包络 320ms 保持高能副歌 `1.02..1.07×` 宏阔包裹，句尾换气 180ms 星空尾音 `1.10..1.16×` 绽放）+ 通透电影空气感（`10.5 kHz` 光泽 + `310~330 Hz` 洁净 IR 高通） | 流行/摇滚/史诗巡演高解析沉浸赏析（工作台默认推荐） |
| **`fancam-live`** | **观众席直拍** | B站/抖音神级现场看台直拍感：`185 Hz` 脱贴耳近讲削减、更明显的看台空气预延迟与通透大场馆人声回音，叠加更宽广的邻座双耳听众包围感（最高 `2.40×` 副歌沸腾） | 追求“手机在看台举起直录”的真实空气距离与现场烟火气 |
| **`classic`** | **经典原版** | 完整保留均衡双耳物理声场（关闭动态闪避，混响恒定温润）并同样享受最远端五大声学支柱，耐听不累耳 | 长时间背景聆听、抒情/原声 Unplugged 曲目 |

---

## 4 层声带谐波真实人声万人声浪

v2.0 彻底重构了 Stage 5 万人声浪引擎，针对三大场馆各自合成 14 秒零接缝立体声真实人声母带，**将传统粉红噪音带来的持续“风声/沙沙声”削减超过 85%**：

1. **Layer 1 · 超低比例 `<520 Hz` 厅堂暖底**：仅保留极克制的低频建筑群声暖底，彻底杜绝高频白噪风声；
2. **Layer 2 · 7 阶声带谐波欢呼人声群（150~260 路）**：以无三角函数复相量 + 7 阶切比雪夫 Rosenberg 声带脉冲激励三类欢呼元音共振峰（`/o/ Woooo~`、`/a/ 哇——！`、`/e-i/ Yeahhh!`），叠加自然音高起伏弧线、颤音、双耳 ITD 与对耳厅堂反射；
3. **Layer 3 · 双掌节奏拍手爆发群（150~170 组）**：每组模拟单名观众 2~5 下连贯节拍掌声，结合 `950 Hz` 掌心空腔共振与 `2400 Hz` 清脆击掌瞬态及双指数衰减；
4. **Layer 4 · 克制现场欢呼哨声（8~12 路）**：`1900~2950 Hz` 弯音唇颤哨声点缀浪潮峰值。

声浪由混响上游纯干声 `dryEnergyAnalyser` 驱动 `stepConcertCrowdDynamicState`：**静谧钢琴前奏自动收敛至 `0.17~0.22×` 并同步压暗声浪低通，副歌 Drop 瞬间爆发至 `1.92~2.40×` 并绽放明亮欢呼，暂停即平滑静默**。

---

## TypeScript / JavaScript SDK 快速上手

本引擎包名为 `live-concert-audio-engine`（`v2.0.0`），零运行时依赖（`dependencies: {}`），100% 向下兼容 v1 全部导出符号，同时完整暴露 v2 的 2D 选座几何、三档风格与七级全通扩散音频图能力。

### 1. 三行代码快速接入 `<audio>` 元素

```ts
import { LiveConcertProcessor } from './src/index.ts';

const audioEl = document.querySelector('audio')!;
const ctx = new AudioContext();

// 创建 v2.0 七级声学处理器（默认启用「SoFi 万人体育场 · IMAX 大电影」）
const concert = new LiveConcertProcessor(ctx, {
  enabled: true,
  venue: 'stadium',
  profile: 'imax-film',
});
// 接入 <audio>（自动同步播放态驱动 IMAX 闪避与 4 层人声声浪）并输出至扬声器
concert.connectMediaElement(audioEl).connect(ctx.destination);
```

### 2. 2D 选座坐标、三档风格实时无爆音切换与遥测

```ts
import {
  LiveConcertProcessor,
  getVenueSeatBlocks,
  resolveConcertSeatTelemetry,
} from './src/index.ts';

const ctx = new AudioContext();
const stadiumBlocks = getVenueSeatBlocks('stadium');
const sec528 = stadiumBlocks.find((b) => b.code === '528')!; // SoFi 528 顶层高空全景看台

const concert = new LiveConcertProcessor(ctx, {
  enabled: true,
  venue: 'stadium',
  profile: 'imax-film',
  presence: 0.62,
  bassPunch: 0.58,
  crowdLevel: 0.22,
  seatX: sec528.anchor.seatX,
  seatY: sec528.anchor.seatY,
});

concert.connectSourceNode(upstreamGainNode).connect(ctx.destination);
concert.setPlayingState(true);

// 实时切换到「观众席直拍」风格（18ms 微淡出无咔哒声切换风格化 IR）
concert.updateSettings({ profile: 'fancam-live' });

// 拖拽 2D 座位到钻石台前 C1（48ms 延迟平滑，100% 零爆音）
const secC1 = stadiumBlocks.find((b) => b.code === 'C1')!;
concert.updateSettings({ seatX: secC1.anchor.seatX, seatY: secC1.anchor.seatY });

// 查询 2D 物理遥测与实时运行指标
const geo = resolveConcertSeatTelemetry('stadium', sec528.anchor);
console.log(geo.sectionName, `${geo.stageDistanceMeters}m`, `${geo.binauralAzimuthDeg}°`);
const telemetry = concert.getRealtimeTelemetry();
console.log(telemetry.inputDbfs, telemetry.crowdSurgeMultiplier);

// A/B 并行纯导线 100% 零相位原声盲听对比
concert.setBypassed(true);
concert.setBypassed(false);

// 释放节点与定时器
concert.dispose();
```

### 3. 离线七级全通渲染并导出 24-bit 高保真演唱会版 WAV

```ts
import {
  getVenueSeatBlocks,
  renderConcertOffline,
  encodeAudioBufferToWavBlob,
  buildConcertWavFilename,
} from './src/index.ts';

const sec528 = getVenueSeatBlocks('stadium').find((b) => b.code === '528')!;

// 使用原生 OfflineAudioContext 完整重放 7 级全通扩散图、2D 选座、IMAX 瞬态差分闪避曲线与 4 层人声声浪自动化
const liveBuffer = await renderConcertOffline(
  sourceAudioBuffer,
  {
    enabled: true,
    venue: 'stadium',
    profile: 'imax-film',
    presence: 0.65,
    bassPunch: 0.6,
    crowdLevel: 0.22,
    seatX: sec528.anchor.seatX,
    seatY: sec528.anchor.seatY,
  },
  {
    onProgress: (p) => console.log(`离线渲染进度：${Math.round(p * 100)}%`),
  }
);

// 零依赖编码 24-bit 录音室级立体声 WAV（内置透明软拐点防削波 + TPDF 抖动，亦支持 16 / 32-bit Float）
const wavBlob = encodeAudioBufferToWavBlob(liveBuffer, { bitDepth: 24 });
const filename = buildConcertWavFilename('晴天.flac', 'SoFi 体育场', 24, {
  profileLabel: 'IMAX 电影',
  seatLabel: '528',
});

const url = URL.createObjectURL(wavBlob);
const link = Object.assign(document.createElement('a'), { href: url, download: filename });
link.click();
URL.revokeObjectURL(url);
```

---

## `index.html` 零构建交互工作台使用指南

无需安装 Node.js、无需构建工具、无需联网加载任何外部脚本：

- **在线体验**：直接访问 GitHub Pages 👉 [https://scaiom.github.io/LiveConcertEngine/](https://scaiom.github.io/LiveConcertEngine/)
- **本地双击秒开**：克隆或下载本仓库后，直接用现代浏览器双击根目录下的 **`index.html`**（100% 单文件纯离线自包含，`file:///` 协议下零跨域报错）。

工作台核心功能一览：
1. **双音源即开即听**：支持拖拽或选择本地 `MP3 / FLAC / WAV / M4A / OGG` 整首音乐；手头无文件时点击 **「▶ 播放内置现场试音 Loop」** 即可体验 16 秒主歌→副歌动态爆发测试曲。
2. **旗舰三层建筑级 2D 选座图 SVG**：完整渲染 SoFi 泰勒 *The Eras Tour* 一体钻石长 T 台与 62 分区（珊瑚红 VIP 内场 + 纯白 `Row 1` 前沿 + 金色 `FOH` + 靛蓝黄金看台 + 发光环廊带 + 200/500 全编号全景层），支持点击选区、指针连续拖拽、键盘方向键微调、**黄金位复位**与各场馆 4 枚快捷机位（如 SoFi 的 `钻石台前` / `西看台` / `东看台` / `高空全景`）。
3. **三档听感风格实时胶囊 & 七级实时遥测**：一键无爆音切换 **`IMAX 大电影`** · **`观众席直拍`** · **`经典原版`**，实时观察 Stage 1 PA 8 段解析频响曲线（拖动至 528 区可直观看到 185Hz 脱近讲与 ISO 9613 百米高频滚降）、双耳舞台方位角指示条、`sideWidth` 舞台收束度、最远端五大支柱激活进度、动态混响闪避增益与 4 层人声声浪沸腾倍率。
4. **快捷键与 24-bit WAV 离线导出**：
   - **`Space`**：播放 / 暂停；
   - **按住 `B` 键**（或点击锁定）：并行纯导线 100% 零相位原声 A/B 盲听对比；
   - **`1 / 2 / 3`**：切换 Livehouse / 万人体育馆 / SoFi 体育场；
   - **`P`**：循环切换三档现场听感风格；
   - 点击 **「导出演唱会版 WAV (24-bit)」**（可选 `24-bit` / `16-bit`），通过 `OfflineAudioContext` 在数秒内离线渲染并导出带当前场馆、风格与分区标签的完整演唱会现场版 `.wav`。

---

## SDK 核心 API 与目录结构

| 模块 | 核心导出符号 | 说明 |
| :--- | :--- | :--- |
| **2D 建筑选座几何**<br>`src/seatGeometry.ts` | `resolveConcertSeatTelemetry` / `getVenueSeatBlocks` / `getVenueSections`<br>`clampSeatToVenue` / `getDefaultSeatForVenue` / `getVenueSeatFacingVector`<br>`sofiBowlPoint` / `arenaBowlPoint` / `SOFI_ERAS_STAGE_GEOMETRY` / `ARENA_STAGE_GEOMETRY` | 零 DOM 依赖纯数学解析几何，覆盖三大场馆 62 真实分区、4 边界射线测距与 3D 座椅朝向双耳方位角 |
| **七级物理声学引擎**<br>`src/concertEngine.ts` | `CONCERT_VENUES` / `CONCERT_ACOUSTIC_PROFILES` / `CONCERT_MODE_DEFAULTS`<br>`computeConcertDspParams`（v1 兼容别名 `solveConcertAcousticParams`）<br>`computeConcertPaResponseDb` / `computeWoodworthItdSec` / `measureImpulseAcousticMetrics`<br>`synthesizeConcertVenueImpulseSamples` / `synthesizeConcertVenueImpulseAsync`<br>`synthesizeConcertCrowdSamples` / `synthesizeConcertCrowdSamplesAsync`<br>`stepConcertReverbDucker` / `stepConcertCrowdDynamicState` / `computeConcertCrowdReactiveGain` | 七级 BRIR 参数求解、PR #158 最远端五大支柱、三档风格、Parseval L2 场馆 IR 合成、4 层声带谐波真实人声声浪合成、ISO 3382 脉冲分析及全部 v1 兼容封装 |
| **实时与离线音频图**<br>`src/concertAudioGraph.ts` | `LiveConcertProcessor` / `ConcertWebAudioSubgraph`<br>`renderConcertOffline` / `computeOfflineReverbDuckerAutomationCurve` / `computeOfflineCrowdAutomationCurve` | 完整 7 级全通扩散实时 Web Audio 处理器与 `OfflineAudioContext` 离线全曲渲染器（含 `imax-film` 瞬态差分闪避自动化与 4 层人声声浪动态亮度自动化） |
| **零依赖 WAV 编解码**<br>`src/wavExporter.ts` | `encodeAudioBufferToWavBlob` / `encodeAudioBufferToWavBuffer` / `encodePcmChannelsToWavBuffer`<br>`parseWavHeader` / `decodeWavBufferToChannels` / `softLimitWavSample` / `buildConcertWavFilename` | 支持 `16-bit PCM`、`24-bit PCM` 与 `32-bit IEEE Float`，内置透明软拐点防削波保护与 TPDF 微抖动 |

```text
LiveConcertEngine/
├── index.html                   # 零构建双击即开 v2.0 旗舰交互试听与 24-bit WAV 离线导出工作台
├── src/
│   ├── index.ts                 # SDK 统一导出入口（完整覆盖 v2 新接口 + v1 向下兼容）
│   ├── seatGeometry.ts          # 三大场馆 62 分区 2D 建筑选座几何与 3D 射线测距引擎
│   ├── concertEngine.ts         # 七级 BRIR 声学求解器、最远端五大支柱、场馆 IR 与 4 层人声声浪合成器
│   ├── concertAudioGraph.ts     # LiveConcertProcessor / ConcertWebAudioSubgraph 与 7 级离线渲染器
│   └── wavExporter.ts           # 零依赖 16 / 24 / 32-bit Float WAV 编解码器
├── tests/
│   ├── seatGeometry.test.ts     # 8 项 62 分区 2D 几何无重叠、边界测距与方位角反对称单元测试
│   └── concertEngine.test.ts    # 25 项七级声学、最远端五大支柱、三档风格、4 层声浪与 WAV 往返单元测试
├── package.json
├── tsconfig.json
├── LICENSE                      # MIT License
└── README.md
```

---

## 运行全量测试与开源协议

### 运行单元测试

需 **Node.js ≥ 22.6.0**（利用原生 `--experimental-strip-types` 直接运行 TypeScript 测试，**无需执行 `npm install`**）：

```bash
git clone https://github.com/Scaiom/LiveConcertEngine.git
cd LiveConcertEngine
npm test
```

或分别执行：

```bash
node --experimental-strip-types tests/seatGeometry.test.ts
node --experimental-strip-types tests/concertEngine.test.ts
```

### 开源声学致敬与独立自研声明

本项目的物理声学建模思想诚挚致敬以下经典开源空间音频项目：

- **[kcat/openal-soft](https://github.com/kcat/openal-soft)**：借鉴 EFX `AL_EFFECT_EAXREVERB` 穹顶漫反射衰减与早晚反射能量分配理念；
- **[Google resonance-audio](https://github.com/resonance-audio/resonance-audio-web-sdk)**：借鉴 `c = 343 m/s` 几何声程早期反射建模与 ISO 9613-1 远距离大气高频吸收思路；
- **[michaelwillis/dragonfly-reverb](https://github.com/michaelwillis/dragonfly-reverb)**：借鉴 M/S 中侧分离保人声清晰度与宽广立体声漫反射场馆发送矩阵设计。

**独立自研声明**：本项目零外部音频采样文件、零第三方运行时依赖（`dependencies: {}`）。所有 2D 场馆建筑几何、场馆×风格立体声脉冲响应（IR）、4 层声带谐波真实人声声浪、七级全通扩散 Web Audio 实时/离线拓扑与无损 WAV 编解码器，均由本项目 100% 纯代码数学建模自研实现。

### 开源协议

本项目基于 **[MIT License](./LICENSE)** 开源，欢迎自由使用、二次开发或集成至任意 Web / Electron / Tauri 音频应用。
