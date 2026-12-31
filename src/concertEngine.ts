/**
 * 演唱会现场物理声学求解器与脉冲/声浪离线合成引擎
 *
 * 架构致敬以下高星开源空间音频项目的声学物理思想（本引擎为 100% 零运行时依赖、纯 TypeScript 原生自研实现）：
 * - kcat/openal-soft：EFX Arena / Auditorium 穹顶漫反射衰减时间结构
 * - resonance-audio/resonance-audio-web-sdk：声速 c = 343 m/s 几何早期反射路径与 ISO 9613-1 空气高频吸声模型
 * - michaelwillis/dragonfly-reverb：M/S 人声保真前置舞台分离与差异化场馆发送矩阵
 *
 * 核心能力：
 * 1. 三大真实尺度演唱会场馆模型（Livehouse 前排 / 万人体育馆 / 露天体育场）；
 * 2. 五级物理声学参数确定性求解器（含并行零损直通保障）；
 * 3. 跨采样率（44.1kHz ~ 192kHz）Parseval L2 能量恒定校准的双声道场馆脉冲响应（IR）合成器；
 * 4. 14 秒四共振峰（440 / 980 / 1850 / 2900 Hz）+ 远景掌声粒子双声道无缝循环「万人现场声浪」合成器；
 * 5. 音乐短时 RMS 能量 -> 万人声浪副歌沸腾包络动态映射引擎。
 */

/** 支持的演唱会场馆类型标识 */
export type ConcertVenueId = 'livehouse' | 'arena' | 'stadium';

/** 场馆元信息（用于 UI 展示、声学参数说明与预估混响尾音时长） */
export interface ConcertVenueMeta {
  /** 场馆唯一标识 */
  id: ConcertVenueId;
  /** 场馆完整中文名 */
  name: string;
  /** 场馆简称 */
  shortName: string;
  /** 声场体感副标题 */
  subtitle: string;
  /** 场馆规模与建筑声学容量标签 */
  capacityLabel: string;
  /** 场馆自然混响衰减总时长（秒） */
  durationSec: number;
  /** 场馆基准首达预延迟（毫秒） */
  preDelayMs: number;
}

/** 演唱会现场声场引擎用户可调参数 */
export interface ConcertModeSettings {
  /** 是否开启演唱会现场声场（false 时严格进入 100% 零相位染色直通） */
  enabled: boolean;
  /** 当前选择的场馆类型 */
  venue: ConcertVenueId;
  /** 场馆临场感：空间混响、早反射与看台交叉回声总强度 (0..1) */
  presence: number;
  /** 低音音墙：66Hz 双 18 寸超低音阵列胸腔冲击力度 (0..1) */
  bassPunch: number;
  /** 听众席位距离：0 = 前排 VIP <-> 0.5 = 内场黄金位 <-> 1.0 = 山顶看台 */
  seatDistance: number;
  /** 万人现场声浪底色音量 (0..1，0 表示彻底关闭观众声浪) */
  crowdLevel: number;
}

/** 标准常温空气声速（米/秒），用于根据真实几何光程计算早期反射与看台回声到达时刻 */
export const CONCERT_SPEED_OF_SOUND_MPS = 343;

/** 万人现场声浪无缝循环缓冲时长（秒），足够长以彻底避免人耳感知周期重复 */
export const CONCERT_CROWD_DURATION_SEC = 14.0;

/** 万人现场声浪合成上限采样率（Hz，16kHz 奈奎斯特已远超 5.2kHz 声浪主频带，避免高采样率 DAC 主线程冗余计算） */
export const CONCERT_CROWD_MAX_SAMPLE_RATE = 32000;

/** 万人大合唱/欢呼声浪的四段人声共振峰中心频率（Hz）：胸腔基频 / 元音主峰 / 喉腔穿透 / 远景唇齿空气 */
export const CONCERT_CROWD_FORMANT_HZ = [440, 980, 1850, 2900] as const;

/** 推荐默认参数（默认关闭，开启即进入「万人体育馆 · 内场黄金位」） */
export const CONCERT_MODE_DEFAULTS: Readonly<ConcertModeSettings> = {
  enabled: false,
  venue: 'arena',
  presence: 0.62,
  bassPunch: 0.58,
  seatDistance: 0.38,
  crowdLevel: 0.2,
};

/** 三大真实尺度演唱会场馆预设目录 */
export const CONCERT_VENUES: readonly ConcertVenueMeta[] = [
  {
    id: 'livehouse',
    name: 'Livehouse 前排',
    shortName: 'Livehouse',
    subtitle: '燥热贴脸 · 强冲击',
    capacityLabel: '600人近场',
    durationSec: 1.42,
    preDelayMs: 14,
  },
  {
    id: 'arena',
    name: '万人体育馆',
    shortName: '体育馆',
    subtitle: '内场黄金位 · 推荐',
    capacityLabel: '1.8万人穹顶',
    durationSec: 3.05,
    preDelayMs: 28,
  },
  {
    id: 'stadium',
    name: '露天体育场',
    shortName: '体育场',
    subtitle: '辽阔巡演 · 全景回声',
    capacityLabel: '6万人巡演',
    durationSec: 3.9,
    preDelayMs: 42,
  },
];

/** 场馆内部物理声学规格定义 */
interface ConcertVenueInternalSpec {
  id: ConcertVenueId;
  durationSec: number;
  preDelaySec: number;
  tailOnsetSec: number;
  decay: number;
  startLpHz: number;
  endLpHz: number;
  erFilterHz: number;
  warmBodyRatio: number;
  erRatio: number;
  tailRatio: number;
  targetL2At48k: number;
  /** 真实物理声程（米，通过 t = pathMeters / 343 换算）及双耳正负交替极性抽头 */
  earlyReflections: ReadonlyArray<{ pathMeters: number; gL: number; gR: number }>;
  /** 参考席位（0.38）处看台左右交叉回声基准时延（ms）、随席位变化跨度（ms）及交叉反馈系数 */
  slapbackBaseLeftMs: number;
  slapbackBaseRightMs: number;
  slapbackSpanMs: number;
  slapbackFeedback: number;
  slapbackScale: number;
  /** 听众席位映射至舞台直达距离范围（米）与线阵 PA 校准参数 */
  stageDistanceRangeMeters: readonly [number, number];
  subWallOffsetDb: number;
  hornBaseDb: number;
  airMaxCutDb: number;
  baseSideWidth: number;
  reverbScale: number;
  extraPreDelayMaxMs: number;
  crowdScale: number;
  crowdMaxSurge: number;
  seedSalt: number;
}

/** 三大场馆物理建模参数表 */
const CONCERT_VENUE_SPECS: Record<ConcertVenueId, ConcertVenueInternalSpec> = {
  // 600 人砖墙与钢架结构 Livehouse：14ms 预延迟，16~54ms 紧凑近场侧墙早反射簇，1.42s 燥热干脆衰减
  livehouse: {
    id: 'livehouse',
    durationSec: 1.42,
    preDelaySec: 0.014,
    tailOnsetSec: 0.026,
    decay: 5.5,
    startLpHz: 5200,
    endLpHz: 1650,
    erFilterHz: 5400,
    warmBodyRatio: 0.14,
    erRatio: 0.44,
    tailRatio: 0.56,
    targetL2At48k: 0.62,
    earlyReflections: [
      { pathMeters: 5.56, gL: 0.88, gR: -0.21 },  // 16.2ms 左侧砖墙首反射
      { pathMeters: 6.38, gL: -0.24, gR: 0.85 },  // 18.6ms 右侧砖墙首反射
      { pathMeters: 7.34, gL: 0.72, gR: 0.28 },   // 21.4ms 顶部灯光桁架
      { pathMeters: 8.4, gL: -0.31, gR: -0.7 },   // 24.5ms 二层挑台下沿
      { pathMeters: 9.54, gL: -0.62, gR: 0.29 },  // 27.8ms 左前斜向墙面
      { pathMeters: 10.77, gL: 0.27, gR: 0.59 },  // 31.4ms 右前斜向墙面
      { pathMeters: 11.97, gL: 0.54, gR: -0.32 }, // 34.9ms 中部顶梁
      { pathMeters: 13.24, gL: -0.29, gR: -0.5 }, // 38.6ms 调音台玻璃挡板
      { pathMeters: 14.47, gL: -0.45, gR: 0.25 }, // 42.2ms 左后墙角
      { pathMeters: 15.74, gL: 0.24, gR: 0.42 },  // 45.9ms 右后墙角
      { pathMeters: 17.08, gL: 0.37, gR: -0.22 }, // 49.8ms 后区吧台左墙
      { pathMeters: 18.38, gL: -0.19, gR: -0.34 },// 53.6ms 后区吧台右墙
    ],
    slapbackBaseLeftMs: 46,
    slapbackBaseRightMs: 58,
    slapbackSpanMs: 12,
    slapbackFeedback: 0.17,
    slapbackScale: 0.24,
    stageDistanceRangeMeters: [4, 18],
    subWallOffsetDb: 0.7,
    hornBaseDb: 2.75,
    airMaxCutDb: -2.2,
    baseSideWidth: 1.58,
    reverbScale: 0.76,
    extraPreDelayMaxMs: 10,
    crowdScale: 0.24,
    crowdMaxSurge: 1.42,
    seedSalt: 0x3b71c2a9,
  },

  // 1.8 万人圆形封闭体育馆穹顶（内场黄金位参考）：28ms 吊挂线阵预延迟，32~98ms 360°阶梯看台双耳反射，3.05s 穹顶丝滑漫反射尾音
  arena: {
    id: 'arena',
    durationSec: 3.05,
    preDelaySec: 0.028,
    tailOnsetSec: 0.056,
    decay: 5.25,
    startLpHz: 4600,
    endLpHz: 1050,
    erFilterHz: 4400,
    warmBodyRatio: 0.08,
    erRatio: 0.3,
    tailRatio: 0.7,
    targetL2At48k: 0.6,
    earlyReflections: [
      { pathMeters: 11.11, gL: 0.86, gR: -0.19 }, // 32.4ms 下层看台左翼
      { pathMeters: 12.14, gL: -0.21, gR: 0.83 }, // 35.4ms 下层看台右翼
      { pathMeters: 13.45, gL: 0.74, gR: 0.25 },  // 39.2ms 中央斗屏马道
      { pathMeters: 14.89, gL: -0.27, gR: -0.71 },// 43.4ms 包厢层右侧檐口
      { pathMeters: 16.43, gL: -0.64, gR: 0.26 }, // 47.9ms 包厢层左侧檐口
      { pathMeters: 18.04, gL: 0.24, gR: 0.6 },   // 52.6ms 中层侧看台右弧
      { pathMeters: 19.69, gL: 0.56, gR: -0.29 }, // 57.4ms 穹顶钢拱左弦
      { pathMeters: 21.4, gL: -0.26, gR: -0.52 }, // 62.4ms 穹顶钢拱右弦
      { pathMeters: 23.15, gL: -0.47, gR: 0.23 }, // 67.5ms 上层看台左弯道
      { pathMeters: 24.94, gL: 0.22, gR: 0.44 },  // 72.7ms 上层看台右弯道
      { pathMeters: 26.79, gL: 0.4, gR: -0.24 },  // 78.1ms 后场左通道环廊
      { pathMeters: 28.61, gL: -0.21, gR: -0.37 },// 83.4ms 后场右通道环廊
      { pathMeters: 30.46, gL: -0.33, gR: 0.19 }, // 88.8ms 对面混凝土阶梯左
      { pathMeters: 32.04, gL: 0.18, gR: 0.31 },  // 93.4ms 对面混凝土阶梯右
      { pathMeters: 33.41, gL: 0.27, gR: -0.17 }, // 97.4ms 体育馆穹顶最高点回弹
    ],
    slapbackBaseLeftMs: 96,
    slapbackBaseRightMs: 114,
    slapbackSpanMs: 22,
    slapbackFeedback: 0.21,
    slapbackScale: 0.3,
    stageDistanceRangeMeters: [12, 62],
    subWallOffsetDb: 0.3,
    hornBaseDb: 2.55,
    airMaxCutDb: -3.0,
    baseSideWidth: 1.72,
    reverbScale: 0.92,
    extraPreDelayMaxMs: 18,
    crowdScale: 0.28,
    crowdMaxSurge: 1.48,
    seedSalt: 0x7f4a7c15,
  },

  // 6 万人露天巡演体育场：42ms 传播预延迟，48~156ms 阶梯混凝土大看台波前簇，2500Hz->880Hz 夜空高频衰减，3.90s 辽阔尾音
  stadium: {
    id: 'stadium',
    durationSec: 3.9,
    preDelaySec: 0.042,
    tailOnsetSec: 0.078,
    decay: 5.05,
    startLpHz: 2500,
    endLpHz: 880,
    erFilterHz: 2800,
    warmBodyRatio: 0.05,
    erRatio: 0.28,
    tailRatio: 0.72,
    targetL2At48k: 0.58,
    earlyReflections: [
      { pathMeters: 16.67, gL: 0.84, gR: -0.17 }, // 48.6ms 下层混凝土看台左区
      { pathMeters: 18.45, gL: -0.19, gR: 0.81 }, // 53.8ms 下层混凝土看台右区
      { pathMeters: 20.51, gL: 0.71, gR: 0.24 },  // 59.8ms 内场延时塔左回波
      { pathMeters: 22.71, gL: -0.25, gR: -0.68 },// 66.2ms 内场延时塔右回波
      { pathMeters: 25.18, gL: -0.61, gR: 0.24 }, // 73.4ms 中层看台立面左
      { pathMeters: 27.68, gL: 0.23, gR: 0.57 },  // 80.7ms 中层看台立面右
      { pathMeters: 30.39, gL: 0.52, gR: -0.26 }, // 88.6ms 悬挑罩棚边缘左
      { pathMeters: 33.07, gL: -0.24, gR: -0.49 },// 96.4ms 悬挑罩棚边缘右
      { pathMeters: 35.95, gL: -0.44, gR: 0.21 }, // 104.8ms 上层大碗看台左
      { pathMeters: 38.9, gL: 0.2, gR: 0.41 },    // 113.4ms 上层大碗看台右
      { pathMeters: 41.91, gL: 0.37, gR: -0.22 }, // 122.2ms 对面下层看台左
      { pathMeters: 44.86, gL: -0.19, gR: -0.35 },// 130.8ms 对面下层看台右
      { pathMeters: 47.95, gL: -0.31, gR: 0.18 }, // 139.8ms 对面顶层山顶看台左
      { pathMeters: 50.69, gL: 0.16, gR: 0.28 },  // 147.8ms 对面顶层山顶看台右
      { pathMeters: 53.3, gL: 0.25, gR: -0.16 },  // 155.4ms 远端体育场外环混凝土壁
    ],
    slapbackBaseLeftMs: 138,
    slapbackBaseRightMs: 164,
    slapbackSpanMs: 32,
    slapbackFeedback: 0.24,
    slapbackScale: 0.34,
    stageDistanceRangeMeters: [22, 118],
    subWallOffsetDb: 0.0,
    hornBaseDb: 2.35,
    airMaxCutDb: -3.4,
    baseSideWidth: 1.82,
    reverbScale: 1.0,
    extraPreDelayMaxMs: 24,
    crowdScale: 0.31,
    crowdMaxSurge: 1.54,
    seedSalt: 0x9e3779b9,
  },
};

/** 第一级：大型线阵主扩 PA 与双 18 寸超低音音墙声学参数 */
export interface ConcertPaParams {
  /** 次声波保护高通截止频率（Hz，默认 40Hz 滤除无意义直流与次声过载） */
  subsonicHpfHz: number;
  /** 次声波高通品质因数 Q */
  subsonicHpfQ: number;
  /** 双 18 寸超低音音墙中心频率（Hz，默认 66Hz） */
  subWallHz: number;
  /** 超低音音墙峰值滤波器 Q 值 */
  subWallQ: number;
  /** 超低音音墙增益（dB，激活时范围 +2.5 ~ +8.0 dB） */
  subWallDb: number;
  /** 浑浊去闷凹槽中心频率（Hz，默认 265Hz） */
  mudCutHz: number;
  /** 去闷凹槽 Q 值 */
  mudCutQ: number;
  /** 去闷凹槽衰减量（dB，激活时范围 -3.2 ~ -1.6 dB） */
  mudCutDb: number;
  /** 线阵号角人声穿透中心频率（Hz，默认 3150Hz） */
  hornPresenceHz: number;
  /** 线阵号角穿透 Q 值 */
  hornPresenceQ: number;
  /** 线阵号角穿透增益（dB，随席位距离衰减，范围 +1.2 ~ +2.8 dB） */
  hornPresenceDb: number;
  /** ISO 9613-1 远距离空气高频吸声搁架频率（Hz，默认 9000Hz） */
  airAbsorptionHz: number;
  /** ISO 9613-1 空气吸声衰减（dB，0 ~ -3.4 dB） */
  airAbsorptionDb: number;
  /** 自动防削波内部预衰减（dB，<= 0） */
  headroomDb: number;
  /** 自动防削波预衰减对应线性增益（0..1） */
  headroomLinear: number;
}

/** 第二级：M/S 脱箱前置舞台投射与人声保真场馆发送矩阵参数 */
export interface ConcertStageParams {
  /** 中置直达声（主唱/底鼓）线性增益 */
  midDirectGain: number;
  /** 侧声道线阵立体声展宽倍率（1.45 ~ 1.88） */
  sideWidth: number;
  /** 侧声道 145Hz 低频锁中锚定低架频率（Hz），防止低频发散轰头 */
  sideBassAnchorHz: number;
  /** 侧声道低频锁中衰减（dB，精确抵消展宽带来的低频增益并额外收紧 2.8dB） */
  sideBassAnchorDb: number;
  /** 前置舞台耳廓双耳早到达左耳延时（秒，默认 13.5ms） */
  frontArrivalLeftSec: number;
  /** 前置舞台耳廓双耳早到达右耳延时（秒，默认 13.82ms，形成 0.32ms 自然耳间时差） */
  frontArrivalRightSec: number;
  /** 耳廓前置滤波高通频率（Hz，1600Hz） */
  frontPinnaHpHz: number;
  /** 耳廓前置滤波低通频率（Hz，4600Hz） */
  frontPinnaLpHz: number;
  /** 前置舞台耳廓早到达混音增益 */
  frontArrivalGain: number;
  /** 差异化场馆混响发送——Mid 占比（0.56，保主唱清晰脱颖） */
  venueSendMidGain: number;
  /** 差异化场馆混响发送——Side 占比（1.22，放大乐器与伴奏空间包围） */
  venueSendSideGain: number;
  /** 场馆发送前高通滤波频率（Hz，200Hz 避免低频糊泥进入混响池） */
  venueSendHpHz: number;
  /** 场馆发送前低通滤波频率（Hz，4600Hz 抑制刺耳金属尾音） */
  venueSendLpHz: number;
}

/** 第三级 A：343 m/s 看台立体声交叉回声（Arena Cross-Slapback）参数 */
export interface ConcertSlapbackParams {
  /** 左声道撞击右侧看台返回时间（秒） */
  delayLeftSec: number;
  /** 右声道撞击左侧看台返回时间（秒） */
  delayRightSec: number;
  /** 回声环路高通截止频率（Hz，210Hz） */
  hpfHz: number;
  /** 回声环路低通截止频率（Hz，2950Hz） */
  lpfHz: number;
  /** 左右交叉反馈系数（0.15 ~ 0.26） */
  feedback: number;
  /** 看台交叉回声总混入增益 */
  mixGain: number;
}

/** 第三级 B & 第四级：物理场馆卷积混响与席位距离预延迟参数 */
export interface ConcertReverbParams {
  /** 场馆类型 */
  venue: ConcertVenueId;
  /** 场馆脉冲总时长（秒） */
  durationSec: number;
  /** 场馆固有基础预延迟（秒） */
  basePreDelaySec: number;
  /** 由听众席位距离引入的额外预延迟（秒） */
  extraPreDelaySec: number;
  /** 实际等效总预延迟（秒） */
  totalPreDelaySec: number;
  /** 物理场馆卷积湿声增益 */
  wetGain: number;
}

/** 第四级：听众席位空间透视描述参数 */
export interface ConcertPerspectiveParams {
  /** 归一化席位距离 (0..1) */
  seatDistance: number;
  /** 估算听众至舞台主扩的物理直达距离（米） */
  stageDistanceMeters: number;
  /** 直观中文席位标签（如「前排 VIP」「内场黄金位」「山顶看台」） */
  seatLabel: string;
}

/** 第五级：音乐驱动型万人现场声浪参数 */
export interface ConcertCrowdParams {
  /** 当前声浪是否应当发声 */
  enabled: boolean;
  /** 归一化声浪设定强度 (0..1) */
  level: number;
  /** 当前场馆在副歌高潮处的最大声浪涌起倍率（1.42 ~ 1.54） */
  maxSurgeMultiplier: number;
}

/** 完整五级演唱会物理声学求解输出快照 */
export interface ConcertDspParams {
  /** 当前声学链路是否激活（false 表示严格 100% 零相位染色直通） */
  active: boolean;
  /** 并行纯导线旁路支路增益（关闭/旁路时严格 1，开启时严格 0） */
  bypassGain: number;
  /** 五级激活支路总门控增益（开启时严格 1，关闭/旁路时严格 0） */
  activeGain: number;
  /** 当前场馆类型 */
  venue: ConcertVenueId;
  /** 第一级：线阵主扩 PA 与双 18 寸超低音音墙 */
  pa: ConcertPaParams;
  /** 第二级：M/S 脱箱前置舞台与差异化场馆发送矩阵 */
  stage: ConcertStageParams;
  /** 第三级 A：看台立体声交叉回声网络 */
  slapback: ConcertSlapbackParams;
  /** 第三级 B & 第四级：场馆物理脉冲卷积与席位预延迟 */
  reverb: ConcertReverbParams;
  /** 第四级：听众席位空间透视信息 */
  perspective: ConcertPerspectiveParams;
  /** 第五级：万人现场声浪配置 */
  crowd: ConcertCrowdParams;
}

/** `ConcertDspParams` 语义别名，便于外部调用方引用 */
export type ConcertAcousticParams = ConcertDspParams;

/** 场馆双声道物理脉冲响应（IR）合成结果 */
export interface ConcertVenueImpulseResult {
  /** 场馆类型 */
  venue: ConcertVenueId;
  /** 左声道脉冲响应采样数据 */
  left: Float32Array<ArrayBuffer>;
  /** 右声道脉冲响应采样数据 */
  right: Float32Array<ArrayBuffer>;
  /** 采样率（Hz） */
  sampleRate: number;
  /** 脉冲时长（秒） */
  durationSec: number;
  /** 内置基础预延迟（秒） */
  preDelaySec: number;
  /** 按 Parseval L2 跨采样率恒定公式计算的目标 L2 范数 */
  targetL2: number;
  /** 实测双声道均方根 L2 范数 */
  measuredL2: number;
  /** 全局绝对峰值（硬限幅 <= 0.85） */
  peak: number;
}

/** 14 秒双声道无缝循环「万人现场声浪」合成结果 */
export interface ConcertCrowdBufferResult {
  /** 左声道声浪采样数据 */
  left: Float32Array<ArrayBuffer>;
  /** 右声道声浪采样数据 */
  right: Float32Array<ArrayBuffer>;
  /** 实际合成采样率（Hz，上限 32kHz） */
  sampleRate: number;
  /** 实际循环时长（秒，约 14.0s） */
  durationSec: number;
  /** 绝对峰值（安全限制 <= 0.72） */
  peak: number;
  /** 立体声有效值 RMS（标定约 0.165） */
  rms: number;
  /** 首尾循环接缝处最大单步幅值跳变（用于无咔哒声校验） */
  loopSeamDelta: number;
  /** 左右声道皮尔逊相关系数（越接近 0 表示双耳包围越宽阔自然） */
  stereoCorrelation: number;
}

/** 离线脉冲/声浪合成器可选配置 */
export interface ConcertSynthesisOptions {
  /** 覆盖默认确定性伪随机种子（便于单测复现或自定义音色变化） */
  seed?: number;
  /** 异步时间分片单次连续计算预算（毫秒，默认 1.5ms，确保 60fps/120fps UI 零掉帧） */
  sliceBudgetMs?: number;
  /** 异步方法中是否在达到时间预算后让出事件循环（默认 true） */
  allowYield?: boolean;
}

/** 音乐短时 RMS 驱动万人声浪计算输入参数 */
export interface ConcertCrowdReactiveInput {
  /** 用户设定的万人声浪强度 (0..1) */
  crowdLevel: number;
  /** 当前场馆类型 */
  venue: ConcertVenueId;
  /** 音乐前级短时 RMS 能量 [0..1] */
  musicRms: number;
  /** 声浪是否处于活跃可发声状态（开启且未旁路且正在播放） */
  active: boolean;
  /** 可选：已经过非对称包络平滑的归一化能量 [0..1]（提供时优先使用） */
  smoothedEnergyNorm?: number;
}

/** 万人现场声浪实时沸腾映射输出 */
export interface ConcertCrowdReactiveResult {
  /** 目标声浪线性增益（已叠加安全上限 0.65） */
  gain: number;
  /** 当前动态涌起倍率（安静前奏 0.78× -> 副歌高潮 1.42×~1.54×） */
  surgeMultiplier: number;
  /** 归一化音乐能量 [0..1] */
  energyNorm: number;
}

// ---------------------------------------------------------------------------
// 1. 参数校验、归一化与席位透视辅助函数
// ---------------------------------------------------------------------------

/** 判断任意值是否为合法的三大场馆标识 */
export function isConcertVenueId(value: unknown): value is ConcertVenueId {
  return value === 'livehouse' || value === 'arena' || value === 'stadium';
}

/** 将数值安全钳位至 [0, 1] 并保留 3 位小数；若非有限数则回退默认值 */
export function clampConcertUnit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 1000) / 1000;
}

/** 补全并安全归一化演唱会配置对象 */
export function normalizeConcertSettings(
  partial?: Partial<ConcertModeSettings> | null
): ConcertModeSettings {
  return {
    enabled:
      typeof partial?.enabled === 'boolean'
        ? partial.enabled
        : CONCERT_MODE_DEFAULTS.enabled,
    venue: isConcertVenueId(partial?.venue)
      ? partial.venue
      : CONCERT_MODE_DEFAULTS.venue,
    presence: clampConcertUnit(
      partial?.presence ?? CONCERT_MODE_DEFAULTS.presence,
      CONCERT_MODE_DEFAULTS.presence
    ),
    bassPunch: clampConcertUnit(
      partial?.bassPunch ?? CONCERT_MODE_DEFAULTS.bassPunch,
      CONCERT_MODE_DEFAULTS.bassPunch
    ),
    seatDistance: clampConcertUnit(
      partial?.seatDistance ?? CONCERT_MODE_DEFAULTS.seatDistance,
      CONCERT_MODE_DEFAULTS.seatDistance
    ),
    crowdLevel: clampConcertUnit(
      partial?.crowdLevel ?? CONCERT_MODE_DEFAULTS.crowdLevel,
      CONCERT_MODE_DEFAULTS.crowdLevel
    ),
  };
}

/** 获取指定场馆的只读元数据 */
export function getConcertVenueMeta(venue: ConcertVenueId): ConcertVenueMeta {
  const found = CONCERT_VENUES.find((item) => item.id === venue);
  return found ?? CONCERT_VENUES[1];
}

/** 根据听众席位距离 (0..1) 生成直观中文席位标签 */
export function formatConcertSeatLabel(seatDistance: number): string {
  const d = clampConcertUnit(seatDistance, CONCERT_MODE_DEFAULTS.seatDistance);
  if (d <= 0.14) return '前排 VIP';
  if (d <= 0.32) return '内场前区';
  if (d <= 0.52) return '内场黄金位';
  if (d <= 0.76) return '看台前排';
  return '山顶看台';
}

/** 根据场馆尺度与席位距离估算听众到舞台主扩的物理直达距离（米） */
export function estimateConcertStageDistanceMeters(
  venue: ConcertVenueId,
  seatDistance: number
): number {
  const spec = CONCERT_VENUE_SPECS[venue];
  const d = clampConcertUnit(seatDistance, CONCERT_MODE_DEFAULTS.seatDistance);
  const [minM, maxM] = spec.stageDistanceRangeMeters;
  return Math.round(minM + (maxM - minM) * d);
}

// ---------------------------------------------------------------------------
// 2. 五级演唱会现场物理声学参数求解器
// ---------------------------------------------------------------------------

function clampRange(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 求解完整五级演唱会物理声学 DSP 参数。
 *
 * 严格零损直通保证：
 * 当 `enabled === false` 或 `masterBypassed === true` 时，求解器返回
 * `active = false`、`bypassGain = 1`、`activeGain = 0`，并将全部 EQ / 回声 / 混响 / 声浪增益置为 `0`，
 * 确保 A/B 盲听对比或关闭状态下音频信号 100% 零相位染色直通。
 *
 * @param rawSettings 用户配置（支持局部传入，自动与默认值合并并钳位）
 * @param masterBypassed 是否处于全局 A/B 原声盲听旁路状态（默认 false）
 */
export function solveConcertAcousticParams(
  rawSettings?: Partial<ConcertModeSettings> | null,
  masterBypassed = false
): ConcertDspParams {
  const settings = normalizeConcertSettings(rawSettings);
  const spec = CONCERT_VENUE_SPECS[settings.venue];
  const stageDistanceMeters = estimateConcertStageDistanceMeters(
    settings.venue,
    settings.seatDistance
  );
  const seatLabel = formatConcertSeatLabel(settings.seatDistance);
  const active = settings.enabled && !masterBypassed;

  if (!active) {
    return {
      active: false,
      bypassGain: 1,
      activeGain: 0,
      venue: settings.venue,
      pa: {
        subsonicHpfHz: 40,
        subsonicHpfQ: 0.707,
        subWallHz: 66,
        subWallQ: 0.88,
        subWallDb: 0,
        mudCutHz: 265,
        mudCutQ: 1.15,
        mudCutDb: 0,
        hornPresenceHz: 3150,
        hornPresenceQ: 0.95,
        hornPresenceDb: 0,
        airAbsorptionHz: 9000,
        airAbsorptionDb: 0,
        headroomDb: 0,
        headroomLinear: 1,
      },
      stage: {
        midDirectGain: 1,
        sideWidth: 1,
        sideBassAnchorHz: 145,
        sideBassAnchorDb: 0,
        frontArrivalLeftSec: 0.0135,
        frontArrivalRightSec: 0.01382,
        frontPinnaHpHz: 1600,
        frontPinnaLpHz: 4600,
        frontArrivalGain: 0,
        venueSendMidGain: 0,
        venueSendSideGain: 0,
        venueSendHpHz: 200,
        venueSendLpHz: 4600,
      },
      slapback: {
        delayLeftSec: spec.slapbackBaseLeftMs / 1000,
        delayRightSec: spec.slapbackBaseRightMs / 1000,
        hpfHz: 210,
        lpfHz: 2950,
        feedback: 0,
        mixGain: 0,
      },
      reverb: {
        venue: settings.venue,
        durationSec: spec.durationSec,
        basePreDelaySec: spec.preDelaySec,
        extraPreDelaySec: 0,
        totalPreDelaySec: spec.preDelaySec,
        wetGain: 0,
      },
      perspective: {
        seatDistance: settings.seatDistance,
        stageDistanceMeters,
        seatLabel,
      },
      crowd: {
        enabled: false,
        level: 0,
        maxSurgeMultiplier: spec.crowdMaxSurge,
      },
    };
  }

  const { presence, bassPunch, seatDistance, crowdLevel } = settings;

  // 第一级：线阵主扩 PA 与双 18 寸超低音音墙
  // - 66Hz 超低音音墙：+2.5 ~ +8.0 dB（前排胸腔冲击最强，山顶衰减 15%）
  // - 265Hz 去闷凹槽：-1.6 ~ -3.2 dB（切除大型场馆中低频驻波浑浊）
  // - 3150Hz 线阵号角穿透：+1.2 ~ +2.8 dB（随席位拉远自然衰减）
  // - 9000Hz ISO 9613-1 空气吸声：0 ~ -3.4 dB（随距离按幂律 d^0.92 衰减高频空气感）
  const distanceSubFactor = 1 - seatDistance * 0.15;
  const subWallDb = round3(
    clampRange(
      2.5 +
        distanceSubFactor *
          (bassPunch * 4.8 + spec.subWallOffsetDb * (0.35 + 0.65 * bassPunch)),
      2.5,
      8.0
    )
  );
  const mudCutDb = round3(
    clampRange(-(1.6 + presence * 0.95 + bassPunch * 0.65), -3.2, -1.6)
  );
  const hornPresenceDb = round3(
    clampRange(
      spec.hornBaseDb - seatDistance * 1.15 + presence * 0.05,
      1.2,
      2.8
    )
  );
  const airAbsorptionDb =
    seatDistance <= 0
      ? 0
      : round3(
          clampRange(spec.airMaxCutDb * Math.pow(seatDistance, 0.92), -3.4, 0)
        );

  // 自动防削波内部预衰减（-4.8 ~ -1.2 dB），保证高响度母带歌曲冲击有力但不猛撞限幅器
  const headroomDb = round3(
    clampRange(
      -(1.35 + (subWallDb - 2.5) * 0.34 + presence * 1.0 + seatDistance * 0.25),
      -4.8,
      -1.2
    )
  );
  const headroomLinear = Math.pow(10, headroomDb / 20);

  // 第二级：M/S 脱箱前置舞台投射
  // - 侧声道展宽 145% ~ 188%，并以 145Hz 低架锁中（精确抵消展宽 dB 并额外收紧 2.8 dB）
  // - 耳廓前置早到达簇：13.5ms L / 13.82ms R + 1.6k~4.6kHz 带通，把主唱从颅内推至眼前舞台
  // - 差异化场馆发送矩阵：0.56 × Mid + 1.22 × Side，混响深邃同时人声依然贴耳清晰
  const sideWidth = round3(
    clampRange(
      spec.baseSideWidth +
        (presence - 0.5) * 0.1 +
        (0.38 - seatDistance) * 0.12,
      1.45,
      1.88
    )
  );
  const sideBoostDb = 20 * Math.log10(sideWidth);
  const sideBassAnchorDb = round3(-(sideBoostDb + 2.8));
  const midDirectGain = round3(
    clampRange(1.04 - seatDistance * 0.24 - presence * 0.1, 0.68, 1.04)
  );
  const frontArrivalGain = round3(
    clampRange((0.12 + presence * 0.16) * (1 - seatDistance * 0.28), 0.08, 0.28)
  );

  // 第三级 A：343 m/s 立体声看台交叉回声网络（210~2950Hz 空气滤波 + 0.15..0.26 交叉反馈）
  const delayLeftMs =
    spec.slapbackBaseLeftMs + (seatDistance - 0.38) * spec.slapbackSpanMs;
  const delayRightMs =
    spec.slapbackBaseRightMs +
    (seatDistance - 0.38) * (spec.slapbackSpanMs * 1.15);
  const slapbackFeedback = round3(
    clampRange(spec.slapbackFeedback + (seatDistance - 0.38) * 0.035, 0.15, 0.26)
  );
  const slapbackMixGain =
    presence <= 0.001
      ? 0
      : round3(
          Math.pow(presence, 0.88) *
            spec.slapbackScale *
            (0.72 + seatDistance * 0.56)
        );

  // 第三级 B & 第四级：物理场馆卷积湿声比例与席位距离预延迟
  const extraPreDelaySec = round3(
    (seatDistance * spec.extraPreDelayMaxMs) / 1000
  );
  const totalPreDelaySec = round3(spec.preDelaySec + extraPreDelaySec);
  const reverbWetGain =
    presence <= 0.001
      ? 0
      : round3(
          Math.pow(presence, 0.82) *
            spec.reverbScale *
            (0.46 + seatDistance * 0.58)
        );

  return {
    active: true,
    bypassGain: 0,
    activeGain: 1,
    venue: settings.venue,
    pa: {
      subsonicHpfHz: 40,
      subsonicHpfQ: 0.707,
      subWallHz: 66,
      subWallQ: 0.88,
      subWallDb,
      mudCutHz: 265,
      mudCutQ: 1.15,
      mudCutDb,
      hornPresenceHz: 3150,
      hornPresenceQ: 0.95,
      hornPresenceDb,
      airAbsorptionHz: 9000,
      airAbsorptionDb,
      headroomDb,
      headroomLinear,
    },
    stage: {
      midDirectGain,
      sideWidth,
      sideBassAnchorHz: 145,
      sideBassAnchorDb,
      frontArrivalLeftSec: 0.0135,
      frontArrivalRightSec: 0.01382,
      frontPinnaHpHz: 1600,
      frontPinnaLpHz: 4600,
      frontArrivalGain,
      venueSendMidGain: 0.56,
      venueSendSideGain: 1.22,
      venueSendHpHz: 200,
      venueSendLpHz: 4600,
    },
    slapback: {
      delayLeftSec: round3(delayLeftMs / 1000),
      delayRightSec: round3(delayRightMs / 1000),
      hpfHz: 210,
      lpfHz: 2950,
      feedback: slapbackFeedback,
      mixGain: slapbackMixGain,
    },
    reverb: {
      venue: settings.venue,
      durationSec: spec.durationSec,
      basePreDelaySec: spec.preDelaySec,
      extraPreDelaySec,
      totalPreDelaySec,
      wetGain: reverbWetGain,
    },
    perspective: {
      seatDistance,
      stageDistanceMeters,
      seatLabel,
    },
    crowd: {
      enabled: crowdLevel > 0.001,
      level: crowdLevel,
      maxSurgeMultiplier: spec.crowdMaxSurge,
    },
  };
}

/** `solveConcertAcousticParams` 兼容别名 */
export const computeConcertDspParams = solveConcertAcousticParams;

// ---------------------------------------------------------------------------
// 3. 解析型双二阶（Biquad）滤波器与第一级线阵 PA 频响评估
// ---------------------------------------------------------------------------

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** RBJ Audio EQ Cookbook 标准双二阶滤波器系数设计 */
function designBiquad(
  type: 'lowpass' | 'highpass' | 'bandpass' | 'peaking' | 'lowshelf' | 'highshelf',
  fc: number,
  sampleRate: number,
  q = 0.7071,
  gainDb = 0
): BiquadCoeffs {
  const safeFc = Math.max(16, Math.min(sampleRate * 0.45, fc));
  const safeQ = Math.max(0.2, Math.min(18, q));
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * safeQ);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) * 0.5;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const A = Math.pow(10, gainDb / 40);
    const shelfAlpha = sinW0 * 0.5 * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * shelfAlpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    const A = Math.pow(10, gainDb / 40);
    const shelfAlpha = sinW0 * 0.5 * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * shelfAlpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  }

  const invA0 = 1 / a0;
  return {
    b0: b0 * invA0,
    b1: b1 * invA0,
    b2: b2 * invA0,
    a1: a1 * invA0,
    a2: a2 * invA0,
  };
}

/** 计算单个双二阶滤波器在指定频率点 `freqHz` 的精确幅频响应（dB） */
function evalBiquadMagDb(
  c: BiquadCoeffs,
  freqHz: number,
  sampleRate: number
): number {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const phi = Math.sin(w * 0.5);
  const phi2 = phi * phi;
  const bSum = c.b0 + c.b1 + c.b2;
  const num =
    bSum * bSum -
    4 * (c.b0 * c.b1 + 4 * c.b0 * c.b2 + c.b1 * c.b2) * phi2 +
    16 * c.b0 * c.b2 * phi2 * phi2;
  const aSum = 1 + c.a1 + c.a2;
  const den =
    aSum * aSum -
    4 * (c.a1 + 4 * c.a2 + c.a1 * c.a2) * phi2 +
    16 * c.a2 * phi2 * phi2;
  if (den <= 1e-12 || num <= 1e-12) return -120;
  return 10 * Math.log10(num / den);
}

/**
 * 解析计算第一级线阵 PA 五段级联滤波器的合成幅频响应（dB，不含预衰减平移）。
 * 当声学引擎处于关闭或旁路状态时，全频段严格返回 `0 dB`。
 */
export function computeConcertPaResponseDb(
  dsp: ConcertDspParams,
  freqHz: number,
  sampleRate = 48000
): number {
  if (!dsp.active) return 0;
  const { pa } = dsp;
  const hpf = designBiquad(
    'highpass',
    pa.subsonicHpfHz,
    sampleRate,
    pa.subsonicHpfQ
  );
  const sub = designBiquad(
    'peaking',
    pa.subWallHz,
    sampleRate,
    pa.subWallQ,
    pa.subWallDb
  );
  const mud = designBiquad(
    'peaking',
    pa.mudCutHz,
    sampleRate,
    pa.mudCutQ,
    pa.mudCutDb
  );
  const horn = designBiquad(
    'peaking',
    pa.hornPresenceHz,
    sampleRate,
    pa.hornPresenceQ,
    pa.hornPresenceDb
  );
  const air = designBiquad(
    'highshelf',
    pa.airAbsorptionHz,
    sampleRate,
    0.707,
    pa.airAbsorptionDb
  );
  return (
    evalBiquadMagDb(hpf, freqHz, sampleRate) +
    evalBiquadMagDb(sub, freqHz, sampleRate) +
    evalBiquadMagDb(mud, freqHz, sampleRate) +
    evalBiquadMagDb(horn, freqHz, sampleRate) +
    evalBiquadMagDb(air, freqHz, sampleRate)
  );
}

// ---------------------------------------------------------------------------
// 4. 确定性伪随机数发生器、双二阶滤波器状态机与非阻塞时间分片工具
// ---------------------------------------------------------------------------

const DEFAULT_SLICE_BUDGET_MS = 1.5;
const SLICE_SAMPLE_STEP = 8192;

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function yieldSlice(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** 32 位 XorShift 确定性伪随机数发生器，保证跨平台脉冲与声浪零偏差可复现 */
class XorShift32 {
  private state: number;

  constructor(seed: number) {
    this.state = (seed | 0) || 0x6d2b79f5;
  }

  /** 生成 [0, 1) 均匀分布随机数 */
  nextUnit(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x;
    return (x >>> 0) / 4294967296;
  }

  /** 生成 [-1, 1) 双极性均匀白噪采样 */
  nextBipolar(): number {
    return this.nextUnit() * 2 - 1;
  }

  /** 生成 [min, max) 区间随机数 */
  range(min: number, max: number): number {
    return min + this.nextUnit() * (max - min);
  }
}

/** Direct Form II Transposed 双二阶滤波器实时处理单元 */
class BiquadFilterState {
  private z1 = 0;
  private z2 = 0;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(c: BiquadCoeffs) {
    this.b0 = c.b0;
    this.b1 = c.b1;
    this.b2 = c.b2;
    this.a1 = c.a1;
    this.a2 = c.a2;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** Paul Kellet 七极点高精度粉红噪声（-3 dB/Oct）整形器 */
class PinkNoiseFilter {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private b3 = 0;
  private b4 = 0;
  private b5 = 0;
  private b6 = 0;

  next(white: number): number {
    this.b0 = 0.99886 * this.b0 + white * 0.0555179;
    this.b1 = 0.99332 * this.b1 + white * 0.0750759;
    this.b2 = 0.969 * this.b2 + white * 0.153852;
    this.b3 = 0.8665 * this.b3 + white * 0.3104856;
    this.b4 = 0.55 * this.b4 + white * 0.5329522;
    this.b5 = -0.7616 * this.b5 - white * 0.016898;
    const pink =
      this.b0 +
      this.b1 +
      this.b2 +
      this.b3 +
      this.b4 +
      this.b5 +
      this.b6 +
      white * 0.5362;
    this.b6 = white * 0.115926;
    return pink * 0.112;
  }
}

// ---------------------------------------------------------------------------
// 5. 三大场馆双声道物理脉冲响应（IR）合成器（适配 ConvolverNode.normalize = false）
// ---------------------------------------------------------------------------

/**
 * 异步时间分片合成场馆双声道物理脉冲响应（IR）。
 *
 * 关键声学特性：
 * - 依据空气声速 `c = 343 m/s` 将真实建筑反射声程（米）放置为双耳极性交替早期反射簇；
 * - 采用双极点随时间渐进低通空气阻尼，彻底避免廉价混响的白噪高频毛刺；
 * - 按 **Parseval L2 跨采样率恒定法则** `targetL2 = targetL2At48k * sqrt(48000 / sr)` 标定总能量，
 *   配合 `ConvolverNode.normalize = false`，确保在 44.1kHz / 48kHz / 96kHz / 192kHz 下湿声响度完全一致；
 * - 严格保留零值预延迟窗、去除直流偏置并将全局峰值硬保护在 `<= 0.85`。
 */
export async function synthesizeConcertVenueImpulseAsync(
  venue: ConcertVenueId,
  sampleRate: number,
  options: ConcertSynthesisOptions = {}
): Promise<ConcertVenueImpulseResult> {
  const sr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const spec = CONCERT_VENUE_SPECS[venue];
  const allowYield = options.allowYield !== false;
  const sliceBudgetMs = Math.max(
    0.5,
    options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS
  );

  const totalSamples = Math.max(256, Math.floor(sr * spec.durationSec));
  const preDelaySamples = Math.min(
    totalSamples - 1,
    Math.max(0, Math.floor(sr * spec.preDelaySec))
  );
  const tailSpan = Math.max(1, totalSamples - preDelaySamples);
  const invTailSpan = 1 / tailSpan;
  const invOnsetSamples = 1 / Math.max(1, sr * spec.tailOnsetSec);
  const expStep = Math.exp(-spec.decay * invTailSpan);
  const erAlpha = Math.exp((-2 * Math.PI * spec.erFilterHz) / sr);
  const erOneMinus = 1 - erAlpha;
  const bodyAlpha = Math.exp((-2 * Math.PI * 360) / sr);
  const bodyOneMinus = 1 - bodyAlpha;
  // Parseval 跨采样率恒定能量标定：采样率加倍时单采样点能量减半，总卷积响度恒定不变
  const targetL2 = spec.targetL2At48k * Math.sqrt(48000 / sr);

  const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const right = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const channels = [left, right];
  const baseSeed = options.seed ?? spec.seedSalt;
  const channelSalts = [0x2f6e2b1d, 0x9e3779b9];

  let energyAccum = 0;
  let globalPeak = 0;
  let sliceStart = nowPerfMs();

  for (let ch = 0; ch < 2; ch++) {
    const erBuf = new Float32Array(totalSamples);
    const tailBuf = new Float32Array(totalSamples);

    // 步骤 1：布置 c = 343 m/s 几何早期反射抽头，并经墙体吸声低通滤波
    for (const tap of spec.earlyReflections) {
      const arrivalSec = tap.pathMeters / CONCERT_SPEED_OF_SOUND_MPS;
      const idx = Math.floor(arrivalSec * sr);
      if (idx >= preDelaySamples && idx < totalSamples) {
        erBuf[idx] += ch === 0 ? tap.gL : tap.gR;
      }
    }

    let erLp = 0;
    let bodyLp = 0;
    let erEnergy = 0;
    for (
      let offset = preDelaySamples;
      offset < totalSamples;
      offset += SLICE_SAMPLE_STEP
    ) {
      const end = Math.min(totalSamples, offset + SLICE_SAMPLE_STEP);
      for (let i = offset; i < end; i++) {
        const rawTap = erBuf[i];
        erLp = erLp * erAlpha + rawTap * erOneMinus;
        let shaped = erLp;
        if (spec.warmBodyRatio > 0) {
          bodyLp = bodyLp * bodyAlpha + erLp * bodyOneMinus;
          shaped = erLp + bodyLp * spec.warmBodyRatio;
        }
        erBuf[i] = shaped;
        erEnergy += shaped * shaped;
      }
      if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
        await yieldSlice();
        sliceStart = nowPerfMs();
      }
    }

    // 步骤 2：构建双极点渐进空气吸声的晚期穹顶/夜空漫反射尾音
    const rng = new XorShift32(
      (baseSeed ^ channelSalts[ch] ^ (ch * 0x7feb352d)) | 1
    );
    let lp1 = 0;
    let lp2 = 0;
    let expDecay = 1;
    let tailEnergy = 0;
    const lpRatio = spec.endLpHz / spec.startLpHz;
    let lpAlpha = Math.exp((-2 * Math.PI * spec.startLpHz) / sr);
    let lpOneMinus = 1 - lpAlpha;

    for (
      let offset = preDelaySamples;
      offset < totalSamples;
      offset += SLICE_SAMPLE_STEP
    ) {
      const end = Math.min(totalSamples, offset + SLICE_SAMPLE_STEP);
      for (let i = offset; i < end; i++) {
        const rel = i - preDelaySamples;
        const t = rel * invTailSpan;
        if ((rel & 63) === 0) {
          const fc = spec.startLpHz * Math.pow(lpRatio, t);
          lpAlpha = Math.exp((-2 * Math.PI * fc) / sr);
          lpOneMinus = 1 - lpAlpha;
        }
        const oneMinusT = 1 - t;
        const rawOnset = rel * invOnsetSamples;
        const onset =
          rawOnset < 1 ? rawOnset * rawOnset * (3 - 2 * rawOnset) : 1;
        const endFade = oneMinusT < 0.06 ? oneMinusT / 0.06 : 1;
        const env = onset * expDecay * endFade;
        expDecay *= expStep;

        const white = rng.nextBipolar();
        lp1 = lp1 * lpAlpha + white * lpOneMinus;
        lp2 = lp2 * lpAlpha + lp1 * lpOneMinus;
        const sample = lp2 * env;
        tailBuf[i] = sample;
        tailEnergy += sample * sample;
      }
      if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
        await yieldSlice();
        sliceStart = nowPerfMs();
      }
    }

    // 步骤 3：按标定能量配比融合早反射与尾音，消除直流偏移并施加 Parseval L2 与峰值安全保护
    const erNorm = erEnergy > 1e-12 ? Math.sqrt(spec.erRatio / erEnergy) : 0;
    const tailNorm =
      tailEnergy > 1e-12 ? Math.sqrt(spec.tailRatio / tailEnergy) : 0;
    const out = channels[ch];

    let mean = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = erBuf[i] * erNorm + tailBuf[i] * tailNorm;
      out[i] = v;
      mean += v;
    }
    mean /= tailSpan;

    let rawEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] - mean;
      out[i] = v;
      rawEnergy += v * v;
    }

    const scale = rawEnergy > 1e-12 ? targetL2 / Math.sqrt(rawEnergy) : 0;
    let chPeak = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] * scale;
      out[i] = v;
      const a = Math.abs(v);
      if (a > chPeak) chPeak = a;
    }

    if (chPeak > 0.85) {
      const clipGuard = 0.85 / chPeak;
      chPeak = 0.85;
      for (let i = preDelaySamples; i < totalSamples; i++) {
        out[i] *= clipGuard;
      }
    }

    let finalEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      finalEnergy += out[i] * out[i];
    }
    energyAccum += finalEnergy;
    if (chPeak > globalPeak) globalPeak = chPeak;
  }

  return {
    venue,
    left,
    right,
    sampleRate: sr,
    durationSec: spec.durationSec,
    preDelaySec: spec.preDelaySec,
    targetL2,
    measuredL2: Math.sqrt(0.5 * energyAccum),
    peak: globalPeak,
  };
}

/**
 * 同步版本场馆双声道物理脉冲响应（IR）合成器（适用于离线单测、Worker 线程或即时预热）。
 * 与异步版本 `synthesizeConcertVenueImpulseAsync` 在相同参数下输出逐采样完全一致。
 */
export function synthesizeConcertVenueImpulseSamples(
  venue: ConcertVenueId,
  sampleRate: number,
  options: Omit<ConcertSynthesisOptions, 'allowYield'> = {}
): ConcertVenueImpulseResult {
  const sr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const spec = CONCERT_VENUE_SPECS[venue];
  const totalSamples = Math.max(256, Math.floor(sr * spec.durationSec));
  const preDelaySamples = Math.min(
    totalSamples - 1,
    Math.max(0, Math.floor(sr * spec.preDelaySec))
  );
  const tailSpan = Math.max(1, totalSamples - preDelaySamples);
  const invTailSpan = 1 / tailSpan;
  const invOnsetSamples = 1 / Math.max(1, sr * spec.tailOnsetSec);
  const expStep = Math.exp(-spec.decay * invTailSpan);
  const erAlpha = Math.exp((-2 * Math.PI * spec.erFilterHz) / sr);
  const erOneMinus = 1 - erAlpha;
  const bodyAlpha = Math.exp((-2 * Math.PI * 360) / sr);
  const bodyOneMinus = 1 - bodyAlpha;
  const targetL2 = spec.targetL2At48k * Math.sqrt(48000 / sr);

  const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const right = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const channels = [left, right];
  const baseSeed = options.seed ?? spec.seedSalt;
  const channelSalts = [0x2f6e2b1d, 0x9e3779b9];

  let energyAccum = 0;
  let globalPeak = 0;

  for (let ch = 0; ch < 2; ch++) {
    const erBuf = new Float32Array(totalSamples);
    const tailBuf = new Float32Array(totalSamples);

    for (const tap of spec.earlyReflections) {
      const arrivalSec = tap.pathMeters / CONCERT_SPEED_OF_SOUND_MPS;
      const idx = Math.floor(arrivalSec * sr);
      if (idx >= preDelaySamples && idx < totalSamples) {
        erBuf[idx] += ch === 0 ? tap.gL : tap.gR;
      }
    }

    let erLp = 0;
    let bodyLp = 0;
    let erEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rawTap = erBuf[i];
      erLp = erLp * erAlpha + rawTap * erOneMinus;
      let shaped = erLp;
      if (spec.warmBodyRatio > 0) {
        bodyLp = bodyLp * bodyAlpha + erLp * bodyOneMinus;
        shaped = erLp + bodyLp * spec.warmBodyRatio;
      }
      erBuf[i] = shaped;
      erEnergy += shaped * shaped;
    }

    const rng = new XorShift32(
      (baseSeed ^ channelSalts[ch] ^ (ch * 0x7feb352d)) | 1
    );
    let lp1 = 0;
    let lp2 = 0;
    let expDecay = 1;
    let tailEnergy = 0;
    const lpRatio = spec.endLpHz / spec.startLpHz;
    let lpAlpha = Math.exp((-2 * Math.PI * spec.startLpHz) / sr);
    let lpOneMinus = 1 - lpAlpha;

    for (let i = preDelaySamples; i < totalSamples; i++) {
      const rel = i - preDelaySamples;
      const t = rel * invTailSpan;
      if ((rel & 63) === 0) {
        const fc = spec.startLpHz * Math.pow(lpRatio, t);
        lpAlpha = Math.exp((-2 * Math.PI * fc) / sr);
        lpOneMinus = 1 - lpAlpha;
      }
      const oneMinusT = 1 - t;
      const rawOnset = rel * invOnsetSamples;
      const onset =
        rawOnset < 1 ? rawOnset * rawOnset * (3 - 2 * rawOnset) : 1;
      const endFade = oneMinusT < 0.06 ? oneMinusT / 0.06 : 1;
      const env = onset * expDecay * endFade;
      expDecay *= expStep;

      const white = rng.nextBipolar();
      lp1 = lp1 * lpAlpha + white * lpOneMinus;
      lp2 = lp2 * lpAlpha + lp1 * lpOneMinus;
      const sample = lp2 * env;
      tailBuf[i] = sample;
      tailEnergy += sample * sample;
    }

    const erNorm = erEnergy > 1e-12 ? Math.sqrt(spec.erRatio / erEnergy) : 0;
    const tailNorm =
      tailEnergy > 1e-12 ? Math.sqrt(spec.tailRatio / tailEnergy) : 0;
    const out = channels[ch];

    let mean = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = erBuf[i] * erNorm + tailBuf[i] * tailNorm;
      out[i] = v;
      mean += v;
    }
    mean /= tailSpan;

    let rawEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] - mean;
      out[i] = v;
      rawEnergy += v * v;
    }

    const scale = rawEnergy > 1e-12 ? targetL2 / Math.sqrt(rawEnergy) : 0;
    let chPeak = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      const v = out[i] * scale;
      out[i] = v;
      const a = Math.abs(v);
      if (a > chPeak) chPeak = a;
    }

    if (chPeak > 0.85) {
      const clipGuard = 0.85 / chPeak;
      chPeak = 0.85;
      for (let i = preDelaySamples; i < totalSamples; i++) {
        out[i] *= clipGuard;
      }
    }

    let finalEnergy = 0;
    for (let i = preDelaySamples; i < totalSamples; i++) {
      finalEnergy += out[i] * out[i];
    }
    energyAccum += finalEnergy;
    if (chPeak > globalPeak) globalPeak = chPeak;
  }

  return {
    venue,
    left,
    right,
    sampleRate: sr,
    durationSec: spec.durationSec,
    preDelaySec: spec.preDelaySec,
    targetL2,
    measuredL2: Math.sqrt(0.5 * energyAccum),
    peak: globalPeak,
  };
}

// ---------------------------------------------------------------------------
// 6. 14 秒四共振峰 + 远景掌声微瞬态「万人现场声浪」无缝循环合成器
// ---------------------------------------------------------------------------

/**
 * 异步时间分片合成 14 秒双声道无缝循环「万人现场声浪」。
 *
 * 物理建模细节：
 * - 四段人声共振峰带通阵列（440 / 980 / 1850 / 2900 Hz）配合左右声道微偏（0.985× / 1.016×），
 *   彻底摆脱粉红噪声或海浪声的机械感；
 * - 整数谐波周期的左右看台起伏调制，自然呼吸同时严格保证首尾相位连续；
 * - 1650 粒带双耳耳间时差（ITD）的远景集群掌声与欢呼微瞬态；
 * - 0.45 秒等功率首尾环绕交叉淡化（Equal-Power Wraparound Crossfade）+ 直流清除 + 峰值 `<= 0.72` 保护。
 */
export async function synthesizeStadiumCrowdSamplesAsync(
  sampleRate = 32000,
  options: ConcertSynthesisOptions = {}
): Promise<ConcertCrowdBufferResult> {
  const nativeSr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 32000;
  const sr = Math.max(16000, Math.min(nativeSr, CONCERT_CROWD_MAX_SAMPLE_RATE));
  const durationSec = CONCERT_CROWD_DURATION_SEC;
  const length = Math.max(4096, Math.floor(sr * durationSec));
  const fadeSamples = Math.min(Math.floor(sr * 0.45), Math.floor(length / 6));
  const rawLength = length + fadeSamples;
  const allowYield = options.allowYield !== false;
  const sliceBudgetMs = Math.max(
    0.5,
    options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS
  );

  const rawLeft = new Float32Array(rawLength);
  const rawRight = new Float32Array(rawLength);
  const rawChannels = [rawLeft, rawRight];
  const baseSeed = options.seed ?? 0x51a7d103;
  const twoPiOverLen = (2 * Math.PI) / length;

  let sliceStart = nowPerfMs();

  // 阶段 1：合成双声道高度去相关的万人人声共振峰底噪床
  for (let ch = 0; ch < 2; ch++) {
    const out = rawChannels[ch];
    const rng = new XorShift32(
      (baseSeed ^ (ch === 0 ? 0x19a34c21 : 0x6c8e9cf5)) | 1
    );
    const pink = new PinkNoiseFilter();

    // 左右看台共振峰中心频率微错位，营造宽阔的双耳环绕听感
    const fShift = ch === 0 ? 0.985 : 1.016;
    const f1 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[0] * fShift, sr, 2.35)
    );
    const f2 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[1] * fShift, sr, 2.75)
    );
    const f3 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[2] * fShift, sr, 3.1)
    );
    const f4 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[3] * fShift, sr, 3.6)
    );
    const airBed = new BiquadFilterState(
      designBiquad('bandpass', ch === 0 ? 310 : 335, sr, 0.9)
    );
    const postHp = new BiquadFilterState(
      designBiquad('highpass', 145, sr, 0.707)
    );
    const postLp = new BiquadFilterState(
      designBiquad('lowpass', 5200, sr, 0.707)
    );

    // 整数谐波周期保障 14 秒接缝处相位完全连续，同时左右看台错相涌动
    const c1 = 1;
    const c2 = ch === 0 ? 2 : 3;
    const c3 = ch === 0 ? 5 : 4;
    const p1 = ch === 0 ? 0.2 : 2.35;
    const p2 = ch === 0 ? 1.15 : 4.1;
    const p3 = ch === 0 ? 2.7 : 0.65;

    for (let offset = 0; offset < rawLength; offset += SLICE_SAMPLE_STEP) {
      const end = Math.min(rawLength, offset + SLICE_SAMPLE_STEP);
      for (let i = offset; i < end; i++) {
        const white = rng.nextBipolar();
        const pk = pink.next(white);

        const v1 = f1.process(pk);
        const v2 = f2.process(pk);
        const v3 = f3.process(pk);
        const v4 = f4.process(pk);
        const roomAir = airBed.process(pk);

        const theta = (i % length) * twoPiOverLen;
        const swellA =
          1 +
          0.16 * Math.sin(c1 * theta + p1) +
          0.11 * Math.sin(c2 * theta + p2) +
          0.06 * Math.sin(c3 * theta + p3);
        const formantShimmer =
          1 +
          0.14 *
            Math.sin((ch === 0 ? 3 : 2) * theta + (ch === 0 ? 0.9 : 3.4));

        const crowdVoice =
          v1 * 1.48 +
          v2 * 1.32 * formantShimmer +
          v3 * 0.94 +
          v4 * 0.56 +
          roomAir * 0.42;

        out[i] = postLp.process(postHp.process(crowdVoice)) * swellA;
      }
      if (allowYield && nowPerfMs() - sliceStart >= sliceBudgetMs) {
        await yieldSlice();
        sliceStart = nowPerfMs();
      }
    }
  }

  // 阶段 2：撒入 1650 粒带看台空气抹平与双耳 ITD 声像定位的远景掌声/欢呼微瞬态
  const grainRng = new XorShift32((baseSeed ^ 0x4b9d2e77) | 1);
  const grainCount = 1650;
  const clusterCount = 11;
  const clusterCenters = new Float32Array(clusterCount);
  for (let c = 0; c < clusterCount; c++) {
    clusterCenters[c] = grainRng.nextUnit() * length;
  }

  for (let g = 0; g < grainCount; g++) {
    // 55% 呈波浪状成群涌起的远景掌声，45% 均匀铺满全场观众席
    let startIdx: number;
    if (grainRng.nextUnit() < 0.55) {
      const center = clusterCenters[g % clusterCount];
      const spread =
        (grainRng.nextUnit() + grainRng.nextUnit() - 1) * sr * 0.65;
      startIdx = Math.floor((((center + spread) % length) + length) % length);
    } else {
      startIdx = Math.floor(grainRng.nextUnit() * length);
    }

    const grainMs = grainRng.range(14, 34);
    const grainLen = Math.max(24, Math.floor((grainMs / 1000) * sr));
    const attackLen = Math.max(
      6,
      Math.floor(grainLen * grainRng.range(0.2, 0.34))
    );
    const pan = grainRng.range(-0.88, 0.88);
    const panAngle = (pan + 1) * 0.25 * Math.PI;
    const gainL = Math.cos(panAngle);
    const gainR = Math.sin(panAngle);
    const amp = grainRng.range(0.055, 0.145);
    const centerHz = grainRng.range(920, 3150);
    const q = grainRng.range(1.6, 3.2);
    const bp = new BiquadFilterState(
      designBiquad('bandpass', centerHz, sr, q)
    );
    // 0.2 ~ 0.75 ms 物理耳间时差（ITD）强化空间立体感
    const itdSamples = Math.round(pan * sr * 0.00075);

    for (let k = 0; k < grainLen; k++) {
      const env =
        k < attackLen
          ? k / attackLen
          : Math.exp(
              -3.4 * ((k - attackLen) / Math.max(1, grainLen - attackLen))
            );
      const sample = bp.process(grainRng.nextBipolar()) * env * amp;
      const idxL = (startIdx + k) % length;
      const idxR = (startIdx + k + itdSamples + length) % length;
      rawLeft[idxL] += sample * gainL;
      rawRight[idxR] += sample * gainR;
    }

    if (
      allowYield &&
      (g & 63) === 63 &&
      nowPerfMs() - sliceStart >= sliceBudgetMs
    ) {
      await yieldSlice();
      sliceStart = nowPerfMs();
    }
  }

  return finalizeCrowdBuffers(rawLeft, rawRight, length, fadeSamples, sr);
}

/**
 * 同步版本 14 秒双声道无缝循环「万人现场声浪」合成器。
 * 与异步版本 `synthesizeStadiumCrowdSamplesAsync` 输出逐采样完全一致。
 */
export function synthesizeStadiumCrowdSamples(
  sampleRate = 32000,
  options: Omit<ConcertSynthesisOptions, 'allowYield'> = {}
): ConcertCrowdBufferResult {
  const nativeSr =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 32000;
  const sr = Math.max(16000, Math.min(nativeSr, CONCERT_CROWD_MAX_SAMPLE_RATE));
  const durationSec = CONCERT_CROWD_DURATION_SEC;
  const length = Math.max(4096, Math.floor(sr * durationSec));
  const fadeSamples = Math.min(Math.floor(sr * 0.45), Math.floor(length / 6));
  const rawLength = length + fadeSamples;

  const rawLeft = new Float32Array(rawLength);
  const rawRight = new Float32Array(rawLength);
  const rawChannels = [rawLeft, rawRight];
  const baseSeed = options.seed ?? 0x51a7d103;
  const twoPiOverLen = (2 * Math.PI) / length;

  for (let ch = 0; ch < 2; ch++) {
    const out = rawChannels[ch];
    const rng = new XorShift32(
      (baseSeed ^ (ch === 0 ? 0x19a34c21 : 0x6c8e9cf5)) | 1
    );
    const pink = new PinkNoiseFilter();
    const fShift = ch === 0 ? 0.985 : 1.016;
    const f1 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[0] * fShift, sr, 2.35)
    );
    const f2 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[1] * fShift, sr, 2.75)
    );
    const f3 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[2] * fShift, sr, 3.1)
    );
    const f4 = new BiquadFilterState(
      designBiquad('bandpass', CONCERT_CROWD_FORMANT_HZ[3] * fShift, sr, 3.6)
    );
    const airBed = new BiquadFilterState(
      designBiquad('bandpass', ch === 0 ? 310 : 335, sr, 0.9)
    );
    const postHp = new BiquadFilterState(
      designBiquad('highpass', 145, sr, 0.707)
    );
    const postLp = new BiquadFilterState(
      designBiquad('lowpass', 5200, sr, 0.707)
    );

    const c1 = 1;
    const c2 = ch === 0 ? 2 : 3;
    const c3 = ch === 0 ? 5 : 4;
    const p1 = ch === 0 ? 0.2 : 2.35;
    const p2 = ch === 0 ? 1.15 : 4.1;
    const p3 = ch === 0 ? 2.7 : 0.65;

    for (let i = 0; i < rawLength; i++) {
      const white = rng.nextBipolar();
      const pk = pink.next(white);
      const v1 = f1.process(pk);
      const v2 = f2.process(pk);
      const v3 = f3.process(pk);
      const v4 = f4.process(pk);
      const roomAir = airBed.process(pk);

      const theta = (i % length) * twoPiOverLen;
      const swellA =
        1 +
        0.16 * Math.sin(c1 * theta + p1) +
        0.11 * Math.sin(c2 * theta + p2) +
        0.06 * Math.sin(c3 * theta + p3);
      const formantShimmer =
        1 +
        0.14 * Math.sin((ch === 0 ? 3 : 2) * theta + (ch === 0 ? 0.9 : 3.4));

      const crowdVoice =
        v1 * 1.48 +
        v2 * 1.32 * formantShimmer +
        v3 * 0.94 +
        v4 * 0.56 +
        roomAir * 0.42;

      out[i] = postLp.process(postHp.process(crowdVoice)) * swellA;
    }
  }

  const grainRng = new XorShift32((baseSeed ^ 0x4b9d2e77) | 1);
  const grainCount = 1650;
  const clusterCount = 11;
  const clusterCenters = new Float32Array(clusterCount);
  for (let c = 0; c < clusterCount; c++) {
    clusterCenters[c] = grainRng.nextUnit() * length;
  }

  for (let g = 0; g < grainCount; g++) {
    let startIdx: number;
    if (grainRng.nextUnit() < 0.55) {
      const center = clusterCenters[g % clusterCount];
      const spread =
        (grainRng.nextUnit() + grainRng.nextUnit() - 1) * sr * 0.65;
      startIdx = Math.floor((((center + spread) % length) + length) % length);
    } else {
      startIdx = Math.floor(grainRng.nextUnit() * length);
    }

    const grainMs = grainRng.range(14, 34);
    const grainLen = Math.max(24, Math.floor((grainMs / 1000) * sr));
    const attackLen = Math.max(
      6,
      Math.floor(grainLen * grainRng.range(0.2, 0.34))
    );
    const pan = grainRng.range(-0.88, 0.88);
    const panAngle = (pan + 1) * 0.25 * Math.PI;
    const gainL = Math.cos(panAngle);
    const gainR = Math.sin(panAngle);
    const amp = grainRng.range(0.055, 0.145);
    const centerHz = grainRng.range(920, 3150);
    const q = grainRng.range(1.6, 3.2);
    const bp = new BiquadFilterState(
      designBiquad('bandpass', centerHz, sr, q)
    );
    const itdSamples = Math.round(pan * sr * 0.00075);

    for (let k = 0; k < grainLen; k++) {
      const env =
        k < attackLen
          ? k / attackLen
          : Math.exp(
              -3.4 * ((k - attackLen) / Math.max(1, grainLen - attackLen))
            );
      const sample = bp.process(grainRng.nextBipolar()) * env * amp;
      const idxL = (startIdx + k) % length;
      const idxR = (startIdx + k + itdSamples + length) % length;
      rawLeft[idxL] += sample * gainL;
      rawRight[idxR] += sample * gainR;
    }
  }

  return finalizeCrowdBuffers(rawLeft, rawRight, length, fadeSamples, sr);
}

/** 对声浪原始缓冲执行等功率环绕交叉淡化、去直流、RMS 标定、安全峰值保护与声学指标统计 */
function finalizeCrowdBuffers(
  rawLeft: Float32Array,
  rawRight: Float32Array,
  length: number,
  fadeSamples: number,
  sr: number
): ConcertCrowdBufferResult {
  const left = new Float32Array(new ArrayBuffer(length * 4));
  const right = new Float32Array(new ArrayBuffer(length * 4));
  const rawChannels = [rawLeft, rawRight];
  const outChannels = [left, right];

  for (let ch = 0; ch < 2; ch++) {
    const src = rawChannels[ch];
    const dst = outChannels[ch];
    dst.set(src.subarray(0, length));
    // 等功率首尾叠合交叉淡化：sin^2(θ) + cos^2(θ) = 1，确保循环接缝处既无咔哒声也无音量塌陷
    for (let i = 0; i < fadeSamples; i++) {
      const u = i / fadeSamples;
      const angle = u * Math.PI * 0.5;
      const fadeIn = Math.sin(angle);
      const fadeOut = Math.cos(angle);
      dst[i] = dst[i] * fadeIn + src[length + i] * fadeOut;
    }
  }

  // 清除直流偏移并标定有效值 RMS 至 0.165，安全峰值限制 <= 0.72
  let sumSq = 0;
  for (let ch = 0; ch < 2; ch++) {
    const dst = outChannels[ch];
    let mean = 0;
    for (let i = 0; i < length; i++) mean += dst[i];
    mean /= length;
    for (let i = 0; i < length; i++) {
      const centered = dst[i] - mean;
      dst[i] = centered;
      sumSq += centered * centered;
    }
  }

  const rawRms = Math.sqrt(sumSq / (2 * length));
  const targetRms = 0.165;
  let scale = rawRms > 1e-8 ? targetRms / rawRms : 1;

  let peak = 0;
  for (let i = 0; i < length; i++) {
    const aL = Math.abs(left[i] * scale);
    const aR = Math.abs(right[i] * scale);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }
  if (peak > 0.72) {
    scale *= 0.72 / peak;
    peak = 0.72;
  }

  let finalSq = 0;
  let dot = 0;
  let eL = 0;
  let eR = 0;
  for (let i = 0; i < length; i++) {
    const l = left[i] * scale;
    const r = right[i] * scale;
    left[i] = l;
    right[i] = r;
    finalSq += l * l + r * r;
    dot += l * r;
    eL += l * l;
    eR += r * r;
  }

  const rms = Math.sqrt(finalSq / (2 * length));
  const stereoCorrelation = dot / Math.sqrt(Math.max(1e-12, eL * eR));
  const loopSeamDelta = Math.max(
    Math.abs(left[length - 1] - left[0]),
    Math.abs(right[length - 1] - right[0])
  );

  return {
    left,
    right,
    sampleRate: sr,
    durationSec: length / sr,
    peak,
    rms,
    loopSeamDelta,
    stereoCorrelation,
  };
}

/** 兼容别名：同步合成 14 秒万人现场声浪 */
export const synthesizeConcertCrowdSamples = synthesizeStadiumCrowdSamples;

/** 兼容别名：异步分片合成 14 秒万人现场声浪 */
export const synthesizeConcertCrowdSamplesAsync =
  synthesizeStadiumCrowdSamplesAsync;

// ---------------------------------------------------------------------------
// 7. 音乐前级 RMS -> 万人声浪沸腾包络与增益动态映射
// ---------------------------------------------------------------------------

/**
 * 现场观众情绪非对称包络跟随器：
 * - 副歌爆发时以 `tau = 0.42s` 迅速沸腾；
 * - 跌入安静间奏/尾奏时以 `tau = 1.08s` 模拟万人欢呼余温自然回落。
 */
export function stepConcertCrowdEnvelope(
  currentEnergy: number,
  targetEnergy: number,
  dtSec = 0.125
): number {
  const cur = clampRange(
    Number.isFinite(currentEnergy) ? currentEnergy : 0,
    0,
    1
  );
  const tgt = clampRange(
    Number.isFinite(targetEnergy) ? targetEnergy : 0,
    0,
    1
  );
  const dt = clampRange(Number.isFinite(dtSec) ? dtSec : 0.125, 0.01, 1.0);
  const tau = tgt >= cur ? 0.42 : 1.08;
  const alpha = 1 - Math.exp(-dt / tau);
  return clampRange(cur + (tgt - cur) * alpha, 0, 1);
}

/**
 * 将音乐前级短时 RMS [0..1] 通过 Smoothstep 映射为归一化音乐兴奋度能量 [0..1]：
 * - `-34 dBFS` 以下（安静前奏/耳语人声）映射至 `0.0`；
 * - `-9 dBFS` 以上（高潮副歌/满编合奏）映射至 `1.0`。
 */
export function computeConcertMusicEnergyNorm(musicRms: number): number {
  if (!Number.isFinite(musicRms) || musicRms <= 1e-5) return 0;
  const dbfs = 20 * Math.log10(musicRms);
  const u = clampRange((dbfs + 34) / 25, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * 计算最终音乐驱动型万人声浪目标线性增益。
 *
 * 物理行为：
 * - 暂停、A/B 旁路、关闭模式或 `crowdLevel === 0` 时严格返回 `gain = 0`；
 * - 安静前奏自动收敛至基准的 `0.78×` 不喧宾夺主；
 * - 副歌高潮自然涌起 `+42% ~ +54%`（依场馆规模分别为 1.42× / 1.48× / 1.54×），带来置身万人现场的沸腾感。
 */
export function computeReactiveCrowdGain(
  params: ConcertCrowdReactiveInput
): ConcertCrowdReactiveResult {
  const level = clampConcertUnit(params.crowdLevel, 0);
  if (!params.active || level <= 0.001) {
    return { gain: 0, surgeMultiplier: 1, energyNorm: 0 };
  }

  const spec = CONCERT_VENUE_SPECS[params.venue];
  const energyNorm =
    typeof params.smoothedEnergyNorm === 'number' &&
    Number.isFinite(params.smoothedEnergyNorm)
      ? clampRange(params.smoothedEnergyNorm, 0, 1)
      : computeConcertMusicEnergyNorm(params.musicRms);

  const quietFloor = 0.78;
  const surgeMultiplier = round3(
    quietFloor + (spec.crowdMaxSurge - quietFloor) * energyNorm
  );
  const baseGain = Math.pow(level, 1.32) * spec.crowdScale;
  const gain = Math.min(0.65, baseGain * surgeMultiplier);

  return {
    gain,
    surgeMultiplier,
    energyNorm: round3(energyNorm),
  };
}

/** `computeReactiveCrowdGain` 兼容别名 */
export const computeConcertCrowdReactiveGain = computeReactiveCrowdGain;
