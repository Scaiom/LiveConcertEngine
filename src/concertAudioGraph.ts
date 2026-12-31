/**
 * 演唱会现场声场引擎 v2.0 —— 七级全通扩散 Web Audio 实时声场控制器与极速离线渲染器
 *
 * 包含三大核心导出：
 * 1. `ConcertWebAudioSubgraph`：模块化七级 BRIR + 3 阶互质全通扩散实时 Web Audio 子图控制器，
 *    供专业播放器/宿主管线直接挂载并支持 2D 选座拖拽平滑调制、三档风格热切换与 `imax-film` 实时双包络混响闪避；
 * 2. `LiveConcertProcessor`：即插即用高层封装处理器（3 行代码接入 `<audio>` / `<video>` / 任意 `AudioNode`），
 *    完整向下兼容 v1 全部公开 API（`connectMediaElement` / `connectSourceNode` / `connectSource` /
 *    `updateSettings` / `setVenue` / `setProfile` / `setSeatPosition` / `setBypassed` / `setBypass` /
 *    `setPlayingState` / `setPlaying` / `getRealtimeTelemetry` / `getTelemetry` / `dispose` 等），
 *    内置 100% 零相位染色纯导线并行旁路与激活支路透明安全软限幅；
 * 3. `renderConcertOffline`：基于原生 `OfflineAudioContext` 构建与实时图 100% 同源的完整七级全通扩散拓扑，
 *    支持 2D 选座、三档风格定制脉冲、`imax-film` 瞬态差分混响/回声闪避离线自动化曲线与 4 层声带谐波万人声浪沸腾自动化。
 *
 * W3C Web Audio `BiquadFilterNode` Q 值工程契约：
 *   全部 `lowpass` 与 `highpass` 滤波器严格采用 `Q.value = 0`（0 dB = 最大平坦 Butterworth，绝不产生截止点谐振峰），
 *   `peaking` 与 `allpass` 滤波器采用无量纲线性 Q 值。
 */

import {
  CONCERT_MODE_DEFAULTS,
  computeConcertCrowdReactiveGain,
  computeConcertDspParams,
  computeConcertMusicEnergyNorm,
  isConcertAcousticProfile,
  isConcertVenueId,
  normalizeConcertSettings,
  stepConcertCrowdDynamicState,
  stepConcertReverbDucker,
  synthesizeConcertCrowdSamplesAsync,
  synthesizeConcertVenueImpulseAsync,
  type ConcertAcousticProfile,
  type ConcertCrowdDynamicState,
  type ConcertCrowdReactiveResult,
  type ConcertDspParams,
  type ConcertModeSettings,
  type ConcertReverbDuckerState,
  type ConcertSeatTelemetry,
  type ConcertVenueId,
} from './concertEngine.ts';
import {
  clampSeatToVenue,
  resolveConcertSeatTelemetry,
} from './seatGeometry.ts';

export type ConcertAudioParamAnchorFn = (
  param: AudioParam,
  now: number,
  fallbackValue?: number
) => number;

/** `ConcertWebAudioSubgraph` 可选扩展配置 */
export interface ConcertWebAudioSubgraphOptions {
  /** 是否在激活支路（wetOutGain 之前）挂载透明安全软限幅器，旁路支路不受影响（默认 false） */
  enableSafetyLimiter?: boolean;
  /** 是否将第 5 级声浪也先汇入安全软限幅器后再经 wetOutGain 输出（默认 false，走外部 crowdDestination） */
  routeCrowdThroughLimiter?: boolean;
  /** 实时 25ms 动态驱动定时器的轮询周期（毫秒，默认 25；设为 0 则禁用内部定时轮询，改由外部主动驱动） */
  autoTimerIntervalMs?: number;
  /** 可选：复用外部提供的前级纯干声 AnalyserNode（零混响回授侧链） */
  externalDryAnalyser?: AnalyserNode | null;
}

/** `LiveConcertProcessor` 初始化可选配置 */
export interface LiveConcertProcessorOptions {
  /** 是否在激活支路末尾挂载透明安全软限幅器防止过载爆音（默认 true） */
  enableSafetyLimiter?: boolean;
  /** 初始是否处于 A/B 原声盲听旁路状态（默认 false） */
  initialBypassed?: boolean;
  /** 初始播放状态（驱动第 4B 级实时混响闪避与第 5 级万人声浪启停，默认 false） */
  initialPlaying?: boolean;
  /** 实时音乐前级能量追踪周期（毫秒，默认 25ms 即 40Hz；设为 0 则改为手动调用 `updateCrowdEnvelope()`） */
  reactivePollIntervalMs?: number;
}

/** `connectMediaElement` 可选配置 */
export interface ConnectMediaElementOptions {
  /** 是否自动监听媒体元素的 `play` / `pause` / `ended` 事件并同步实时声浪与混响闪避启停（默认 true） */
  autoSyncPlayingState?: boolean;
}

/** `LiveConcertProcessor.getRealtimeTelemetry()` 返回的实时声学遥测快照 */
export interface ConcertRealtimeTelemetry {
  /** 前级输入瞬时线性 RMS [0..1+] */
  inputRms: number;
  /** 前级输入瞬时电平（dBFS，静音时钳位至 -96 dBFS） */
  inputDbfs: number;
  /** 声场输出瞬时线性 RMS [0..1+] */
  outputRms: number;
  /** 声场输出瞬时电平（dBFS，静音时钳位至 -96 dBFS） */
  outputDbfs: number;
  /** 归一化副歌能量活跃度 [0..1] */
  crowdEnergyNorm: number;
  /** 当前万人声浪副歌沸腾激励倍率（0.16× ~ 2.40×） */
  crowdSurgeMultiplier: number;
  /** 当前万人声浪实际目标线性增益 */
  crowdGain: number;
  /** 当前万人声浪动态低通亮度倍率 [0.42..1.18] */
  crowdLpCutoffScale: number;
  /** 当前副歌爆发瞬态涌起指标 [0..1] */
  crowdOnsetBoost: number;
  /** 当前 `imax-film` 实时瞬态差分混响闪避倍率（非闪避态恒为 1.0） */
  reverbDuckerGainMult: number;
  /** 当前 `imax-film` 实时回声闪避倍率（非闪避态恒为 1.0） */
  echoDuckerGainMult: number;
  /** 当前 2D 场馆选座实时物理几何遥测 */
  seatTelemetry: ConcertSeatTelemetry;
  /** 七级演唱会声学链路当前是否激活 */
  active: boolean;
  /** 当前是否处于 A/B 原声盲听旁路状态 */
  bypassed: boolean;
  /** 当前是否处于播放态 */
  playing: boolean;
  /** 当前生效的完整七级物理声学参数快照 */
  params: ConcertDspParams;
}

/** `renderConcertOffline` 离线渲染可选配置 */
export interface RenderConcertOfflineOptions {
  /** 渲染进度回调，取值范围 [0, 1] */
  onProgress?: (progress: number) => void;
  /** 尾部额外保留的场馆混响自然余韵时长（秒），默认按场馆混响时长自动推算 */
  tailDurationSec?: number;
  /** 音频末尾自然渐弱淡出时长（秒，默认 0.45 秒，防止文件结尾截断咔哒声） */
  tailFadeOutSec?: number;
  /** 是否启用激活支路透明安全软限幅器防削波（默认 true） */
  enableSafetyLimiter?: boolean;
  /**
   * 当 `settings.enabled` 未显式指定时默认按 `true` 渲染演唱会效果；
   * 若希望无论 `settings.enabled` 为何值都强制按开启状态渲染，可设为 `true`
   */
  forceEnable?: boolean;
  /** 可选：直接注入已解析好的 2D 场馆座位遥测对象 */
  explicitTelemetry?: ConcertSeatTelemetry | null;
}

/** 离线渲染预计算万人声浪包络自动化关键帧 */
export interface OfflineCrowdAutomationPoint {
  /** 时间戳（秒） */
  timeSec: number;
  /** 目标声浪线性增益 */
  gain: number;
  /** 该时刻归一化音乐能量 [0..1] */
  energyNorm: number;
  /** 该时刻副歌沸腾倍率 */
  surgeMultiplier: number;
  /** 该时刻声浪动态低通亮度缩放 [0.42..1.18] */
  lpCutoffScale: number;
  /** 该时刻实际声浪低通截止频率（Hz） */
  lpHz: number;
}

/** 离线渲染预计算 `imax-film` 双包络瞬态差分混响/回声闪避自动化关键帧 */
export interface OfflineReverbDuckerAutomationPoint {
  /** 时间戳（秒） */
  timeSec: number;
  /** 场馆卷积混响实时闪避/绽放倍率 */
  reverbGainMult: number;
  /** 看台反射与 SoFi 三层巨碗回声实时闪避倍率 */
  echoGainMult: number;
  /** 快包络能量（25ms 攻 / 90ms 释） */
  fastEnergy: number;
  /** 慢乐句包络能量（320ms 攻 / 650ms 释） */
  phraseEnergy: number;
}

/** 防止同一 `AudioContext` 重复对同一个 `<audio>` 调用 `createMediaElementSource` 抛 `InvalidStateError` */
const mediaElementSourceCache = new WeakMap<
  AudioContext,
  WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>
>();

function nowPerfMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function rmsToDbfs(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 1e-5) return -96;
  return Math.max(-96, Math.round(20 * Math.log10(rms) * 100) / 100);
}

/**
 * 单位小信号斜率模拟功放软饱和曲线：f(x) = tanh(k * x) / k。
 * 严格满足 f(0) = 0、f'(0) = 1.0（零电平跳变）、零直流偏置，并在瞬态峰值处提供乐感压缩。
 */
function buildUnitySlopeSoftSaturationCurve(
  k = 1.35,
  samples = 1025
): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const mid = (samples - 1) * 0.5;
  for (let i = 0; i < samples; i++) {
    const x = (i - mid) / mid;
    curve[i] = Math.tanh(k * x) / k;
  }
  return curve;
}

/**
 * 创建 3 阶 Schroeder/Moorer 互质频率全通扩散器级联网络。
 * 全频段幅频响应严格平坦 0 dB（零音色染色且在反馈环路中绝对稳定），
 * 同时将冰冷离散的数字延时抽头柔和弥散为丝绒质感的建筑混凝土/看台反射声簇。
 */
function createAllPassDiffuserChain(
  ctx: BaseAudioContext,
  freqsHz: readonly [number, number, number],
  qValues: readonly [number, number, number],
  track?: <T extends AudioNode>(node: T) => T
): { input: BiquadFilterNode; output: BiquadFilterNode } {
  const keep = track ?? (<T extends AudioNode>(n: T) => n);
  const ap1 = keep(ctx.createBiquadFilter());
  ap1.type = 'allpass';
  ap1.frequency.value = freqsHz[0];
  ap1.Q.value = qValues[0];

  const ap2 = keep(ctx.createBiquadFilter());
  ap2.type = 'allpass';
  ap2.frequency.value = freqsHz[1];
  ap2.Q.value = qValues[1];

  const ap3 = keep(ctx.createBiquadFilter());
  ap3.type = 'allpass';
  ap3.frequency.value = freqsHz[2];
  ap3.Q.value = qValues[2];

  ap1.connect(ap2);
  ap2.connect(ap3);
  return { input: ap1, output: ap3 };
}

function defaultAnchorParam(
  param: AudioParam,
  now: number,
  fallbackValue = 0
): number {
  const ext = param as AudioParam & {
    cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
  };
  if (typeof ext.cancelAndHoldAtTime === 'function') {
    try {
      ext.cancelAndHoldAtTime(now);
      return Number.isFinite(param.value) ? param.value : fallbackValue;
    } catch {
      // fall through
    }
  }
  const current = Number.isFinite(param.value) ? param.value : fallbackValue;
  try {
    param.cancelScheduledValues(now);
    param.setValueAtTime(current, now);
  } catch {
    param.value = current;
  }
  return current;
}

// ---------------------------------------------------------------------------
// 统一七级全通扩散 Web Audio 节点图工厂（实时与离线 100% 同源复用）
// ---------------------------------------------------------------------------

interface Concert7StageGraphNodes {
  allNodes: AudioNode[];
  // Stage 0
  bypassGain: GainNode;
  activeInGain: GainNode;
  wetOutGain: GainNode;
  // Stage 1
  headroomGain: GainNode;
  subsonicHp: BiquadFilterNode;
  subWallFilter: BiquadFilterNode;
  chestBodyFilter: BiquadFilterNode;
  mudCutFilter: BiquadFilterNode;
  hornPresenceFilter: BiquadFilterNode;
  delayRingFilter: BiquadFilterNode;
  airAbsorptionFilter: BiquadFilterNode;
  paOffAxisLp: BiquadFilterNode;
  paSatDryGain: GainNode;
  paSatWetGain: GainNode;
  // Stage 2
  midDirectGain: GainNode;
  sideBassAnchorFilter: BiquadFilterNode;
  sideGain: GainNode;
  frontPinnaHp: BiquadFilterNode;
  frontPinnaLp: BiquadFilterNode;
  frontArrivalGain: GainNode;
  frontDelayL: DelayNode;
  frontDelayR: DelayNode;
  directDelayL: DelayNode;
  directDelayR: DelayNode;
  headShadowL: BiquadFilterNode;
  headShadowR: BiquadFilterNode;
  headShadowLpL: BiquadFilterNode;
  headShadowLpR: BiquadFilterNode;
  directIldGainL: GainNode;
  directIldGainR: GainNode;
  // Dragonfly M/S Venue Send
  venueSendMidGain: GainNode;
  venueSendSideGain: GainNode;
  venueSendHp: BiquadFilterNode;
  venueSendLp: BiquadFilterNode;
  // Stage 3
  erWallLp: BiquadFilterNode;
  erLeftDelay: DelayNode;
  erLeftGainL: GainNode;
  erLeftGainR: GainNode;
  erRightDelay: DelayNode;
  erRightGainL: GainNode;
  erRightGainR: GainNode;
  erRearDelayL: DelayNode;
  erRearDelayR: DelayNode;
  erRearGainL: GainNode;
  erRearGainR: GainNode;
  erCanopyDelayL: DelayNode;
  erCanopyDelayR: DelayNode;
  erCanopyGainL: GainNode;
  erCanopyGainR: GainNode;
  // Stage 4A
  slapDelayL: DelayNode;
  slapDelayR: DelayNode;
  slapHpL: BiquadFilterNode;
  slapLpL: BiquadFilterNode;
  slapHpR: BiquadFilterNode;
  slapLpR: BiquadFilterNode;
  slapFbLtoR: GainNode;
  slapFbRtoL: GainNode;
  slapbackMixGainL: GainNode;
  slapbackMixGainR: GainNode;
  stEchoHp: BiquadFilterNode;
  stEchoLp: BiquadFilterNode;
  stTap1DelayL: DelayNode;
  stTap1DelayR: DelayNode;
  stTap2DelayL: DelayNode;
  stTap2DelayR: DelayNode;
  stTap3DelayL: DelayNode;
  stTap3DelayR: DelayNode;
  stFbLtoR: GainNode;
  stFbRtoL: GainNode;
  stFbLpL: BiquadFilterNode;
  stFbLpR: BiquadFilterNode;
  stEchoMixGainL: GainNode;
  stEchoMixGainR: GainNode;
  // Stage 4B
  reverbPreDelay: DelayNode;
  convolver: ConvolverNode;
  reverbPostWarmth: BiquadFilterNode;
  reverbWetGain: GainNode;
  reverbDuckGain: GainNode;
  echoDuckGainL: GainNode;
  echoDuckGainR: GainNode;
  reverbPanGainL: GainNode;
  reverbPanGainR: GainNode;
  // Analysers (real-time only)
  dryEnergyAnalyser: AnalyserNode | null;
  energyAnalyser: AnalyserNode | null;
  // Stage 5
  crowdInputBus: GainNode;
  crowdHp: BiquadFilterNode;
  crowdLp: BiquadFilterNode;
  crowdSideGain: GainNode;
  crowdPanGainL: GainNode;
  crowdPanGainR: GainNode;
  crowdGain: GainNode;
  // Optional Safety Limiter on active branch only
  safetyLimiter: DynamicsCompressorNode | null;
}

function buildConcert7StageNodes(
  ctx: BaseAudioContext,
  inputNode: AudioNode,
  outputNode: AudioNode,
  crowdDestination: AudioNode | null,
  options: {
    enableSafetyLimiter: boolean;
    routeCrowdThroughLimiter: boolean;
    enableAnalysers: boolean;
    externalDryAnalyser?: AnalyserNode | null;
  }
): Concert7StageGraphNodes {
  const allNodes: AudioNode[] = [];
  const track = <T extends AudioNode>(node: T): T => {
    allNodes.push(node);
    return node;
  };

  // -------------------------------------------------------------------------
  // Stage 0: True Parallel Zero-Phase Bypass Router
  // -------------------------------------------------------------------------
  const bypassGain = track(ctx.createGain());
  bypassGain.gain.value = 1;
  const activeInGain = track(ctx.createGain());
  activeInGain.gain.value = 0;
  const wetOutGain = track(ctx.createGain());
  wetOutGain.gain.value = 0;

  const sumNode = track(ctx.createGain());
  sumNode.gain.value = 1;
  const activeBus = track(ctx.createGain());
  activeBus.gain.value = 1;
  const activeBusMerger = track(ctx.createChannelMerger(2));
  activeBusMerger.connect(activeBus);

  inputNode.connect(bypassGain);
  bypassGain.connect(sumNode);

  // -------------------------------------------------------------------------
  // Stage 1: Line-Array PA Transfer Function + Oculus Delay-Ring + Off-Axis LPF + Warmth
  // -------------------------------------------------------------------------
  const headroomGain = track(ctx.createGain());
  headroomGain.gain.value = 1;

  const subsonicHp = track(ctx.createBiquadFilter());
  subsonicHp.type = 'highpass';
  subsonicHp.frequency.value = 36;
  subsonicHp.Q.value = 0; // W3C Web Audio highpass Q is in dB: 0 dB = maximally flat Butterworth

  const subWallFilter = track(ctx.createBiquadFilter());
  subWallFilter.type = 'peaking';
  subWallFilter.frequency.value = 56;
  subWallFilter.Q.value = 0.9;
  subWallFilter.gain.value = 0;

  const chestBodyFilter = track(ctx.createBiquadFilter());
  chestBodyFilter.type = 'peaking';
  chestBodyFilter.frequency.value = 120;
  chestBodyFilter.Q.value = 1.1;
  chestBodyFilter.gain.value = 0;

  const mudCutFilter = track(ctx.createBiquadFilter());
  mudCutFilter.type = 'peaking';
  mudCutFilter.frequency.value = 320;
  mudCutFilter.Q.value = 1.05;
  mudCutFilter.gain.value = 0;

  const hornPresenceFilter = track(ctx.createBiquadFilter());
  hornPresenceFilter.type = 'peaking';
  hornPresenceFilter.frequency.value = 3150;
  hornPresenceFilter.Q.value = 0.92;
  hornPresenceFilter.gain.value = 0;

  const delayRingFilter = track(ctx.createBiquadFilter());
  delayRingFilter.type = 'peaking';
  delayRingFilter.frequency.value = 4600;
  delayRingFilter.Q.value = 0.9;
  delayRingFilter.gain.value = 0;

  const airAbsorptionFilter = track(ctx.createBiquadFilter());
  airAbsorptionFilter.type = 'highshelf';
  airAbsorptionFilter.frequency.value = 10500;
  airAbsorptionFilter.gain.value = 0;

  const paOffAxisLp = track(ctx.createBiquadFilter());
  paOffAxisLp.type = 'lowpass';
  paOffAxisLp.frequency.value = 19400;
  paOffAxisLp.Q.value = 0; // 0 dB flat Butterworth rolloff

  const paWarmthShaper = track(ctx.createWaveShaper());
  paWarmthShaper.curve = buildUnitySlopeSoftSaturationCurve(1.35);
  paWarmthShaper.oversample = '2x';
  const paSatDryGain = track(ctx.createGain());
  paSatDryGain.gain.value = 1;
  const paSatWetGain = track(ctx.createGain());
  paSatWetGain.gain.value = 0;
  const paOut = track(ctx.createGain());
  paOut.gain.value = 1;

  // Pre-reverb dry sidechain analyser inline on active path (0 extra nodes on bypass path!)
  let dryEnergyAnalyser: AnalyserNode | null =
    options.externalDryAnalyser ?? null;
  inputNode.connect(activeInGain);
  if (options.enableAnalysers && !dryEnergyAnalyser) {
    dryEnergyAnalyser = track(ctx.createAnalyser());
    dryEnergyAnalyser.fftSize = 256;
    dryEnergyAnalyser.smoothingTimeConstant = 0.45;
    activeInGain.connect(dryEnergyAnalyser);
    dryEnergyAnalyser.connect(headroomGain);
  } else {
    activeInGain.connect(headroomGain);
  }

  headroomGain.connect(subsonicHp);
  subsonicHp.connect(subWallFilter);
  subWallFilter.connect(chestBodyFilter);
  chestBodyFilter.connect(mudCutFilter);
  mudCutFilter.connect(hornPresenceFilter);
  hornPresenceFilter.connect(delayRingFilter);
  delayRingFilter.connect(airAbsorptionFilter);
  airAbsorptionFilter.connect(paOffAxisLp);

  paOffAxisLp.connect(paSatDryGain);
  paSatDryGain.connect(paOut);
  paOffAxisLp.connect(paWarmthShaper);
  paWarmthShaper.connect(paSatWetGain);
  paSatWetGain.connect(paOut);

  // -------------------------------------------------------------------------
  // Stage 2: Pure Full-Band Phase-Coherent M/S Direct Stage + Dual-Wavefront
  //          Front-Stage Air Cluster + Natural Haas 3D Lateral Steering
  // -------------------------------------------------------------------------
  const msSplitter = track(ctx.createChannelSplitter(2));
  const midInL = track(ctx.createGain());
  const midInR = track(ctx.createGain());
  midInL.gain.value = 0.5;
  midInR.gain.value = 0.5;
  const midBus = track(ctx.createGain());
  midBus.gain.value = 1;

  const sideInL = track(ctx.createGain());
  const sideInR = track(ctx.createGain());
  sideInL.gain.value = 0.5;
  sideInR.gain.value = -0.5;
  const sideBus = track(ctx.createGain());
  sideBus.gain.value = 1;

  paOut.connect(msSplitter);
  msSplitter.connect(midInL, 0);
  msSplitter.connect(midInR, 1);
  midInL.connect(midBus);
  midInR.connect(midBus);
  msSplitter.connect(sideInL, 0);
  msSplitter.connect(sideInR, 1);
  sideInL.connect(sideBus);
  sideInR.connect(sideBus);

  const midDirectGain = track(ctx.createGain());
  midDirectGain.gain.value = 1;
  // Smooth 145Hz low-shelf on Side channel only: anchors sub-bass cleanly with zero crossover phase tear!
  const sideBassAnchorFilter = track(ctx.createBiquadFilter());
  sideBassAnchorFilter.type = 'lowshelf';
  sideBassAnchorFilter.frequency.value = 145;
  sideBassAnchorFilter.gain.value = 0;

  const sideGain = track(ctx.createGain());
  sideGain.gain.value = 1;
  const sideToL = track(ctx.createGain());
  const sideToR = track(ctx.createGain());
  sideToL.gain.value = 1;
  sideToR.gain.value = -1;

  // Front-Stage Out-of-Head Early Arrival / Far-Field Dual-Wavefront Air Cluster
  // Near/mid (d<=0.55): 13.50ms L / 13.82ms R, 1.6k..4.6kHz; Far (d>0.55): dynamically widens & delays
  const frontPinnaHp = track(ctx.createBiquadFilter());
  frontPinnaHp.type = 'highpass';
  frontPinnaHp.frequency.value = 1600;
  frontPinnaHp.Q.value = 0; // 0 dB flat Butterworth
  const frontPinnaLp = track(ctx.createBiquadFilter());
  frontPinnaLp.type = 'lowpass';
  frontPinnaLp.frequency.value = 4600;
  frontPinnaLp.Q.value = 0; // 0 dB flat Butterworth
  const frontArrivalGain = track(ctx.createGain());
  frontArrivalGain.gain.value = 0;
  const frontDelayL = track(ctx.createDelay(0.05));
  const frontDelayR = track(ctx.createDelay(0.05));
  frontDelayL.delayTime.value = 0.0135;
  frontDelayR.delayTime.value = 0.01382;

  const directStageMerger = track(ctx.createChannelMerger(2));
  midBus.connect(midDirectGain);
  midDirectGain.connect(directStageMerger, 0, 0);
  midDirectGain.connect(directStageMerger, 0, 1);

  midBus.connect(frontPinnaHp);
  frontPinnaHp.connect(frontPinnaLp);
  frontPinnaLp.connect(frontArrivalGain);
  frontArrivalGain.connect(frontDelayL);
  frontArrivalGain.connect(frontDelayR);
  frontDelayL.connect(directStageMerger, 0, 0);
  frontDelayR.connect(directStageMerger, 0, 1);

  sideBus.connect(sideBassAnchorFilter);
  sideBassAnchorFilter.connect(sideGain);
  sideGain.connect(sideToL);
  sideGain.connect(sideToR);
  sideToL.connect(directStageMerger, 0, 0);
  sideToR.connect(directStageMerger, 0, 1);

  // Pure Full-Band Lateral 3D Steering (completely transparent 0dB / 0ms delta at center 0°!)
  const directEarSplitter = track(ctx.createChannelSplitter(2));
  directStageMerger.connect(directEarSplitter);

  const directDelayL = track(ctx.createDelay(0.02));
  const directDelayR = track(ctx.createDelay(0.02));
  directDelayL.delayTime.value = 0.0005;
  directDelayR.delayTime.value = 0.0005;

  const headShadowL = track(ctx.createBiquadFilter());
  headShadowL.type = 'highshelf';
  headShadowL.frequency.value = 2400;
  headShadowL.gain.value = 0;

  const headShadowR = track(ctx.createBiquadFilter());
  headShadowR.type = 'highshelf';
  headShadowR.frequency.value = 2400;
  headShadowR.gain.value = 0;

  const headShadowLpL = track(ctx.createBiquadFilter());
  headShadowLpL.type = 'lowpass';
  headShadowLpL.frequency.value = 20000;
  headShadowLpL.Q.value = 0; // 0 dB flat Butterworth

  const headShadowLpR = track(ctx.createBiquadFilter());
  headShadowLpR.type = 'lowpass';
  headShadowLpR.frequency.value = 20000;
  headShadowLpR.Q.value = 0; // 0 dB flat Butterworth

  const directIldGainL = track(ctx.createGain());
  const directIldGainR = track(ctx.createGain());
  directIldGainL.gain.value = 1;
  directIldGainR.gain.value = 1;

  directEarSplitter.connect(directDelayL, 0);
  directDelayL.connect(headShadowL);
  headShadowL.connect(headShadowLpL);
  headShadowLpL.connect(directIldGainL);
  directIldGainL.connect(activeBusMerger, 0, 0);

  directEarSplitter.connect(directDelayR, 1);
  directDelayR.connect(headShadowR);
  headShadowR.connect(headShadowLpR);
  headShadowLpR.connect(directIldGainR);
  directIldGainR.connect(activeBusMerger, 0, 1);

  // -------------------------------------------------------------------------
  // Dragonfly Vocal-Preserving M/S Venue Send Matrix
  // -------------------------------------------------------------------------
  const venueSendMidGain = track(ctx.createGain());
  venueSendMidGain.gain.value = 0;
  const venueSendSideGain = track(ctx.createGain());
  venueSendSideGain.gain.value = 0;
  const venueSideToL = track(ctx.createGain());
  const venueSideToR = track(ctx.createGain());
  venueSideToL.gain.value = 1;
  venueSideToR.gain.value = -1;
  const venueSendMerger = track(ctx.createChannelMerger(2));

  const venueSendHp = track(ctx.createBiquadFilter());
  venueSendHp.type = 'highpass';
  venueSendHp.frequency.value = 300;
  venueSendHp.Q.value = 0; // 0 dB flat Butterworth
  const venueSendLp = track(ctx.createBiquadFilter());
  venueSendLp.type = 'lowpass';
  venueSendLp.frequency.value = 4700;
  venueSendLp.Q.value = 0; // 0 dB flat Butterworth

  midBus.connect(venueSendMidGain);
  venueSendMidGain.connect(venueSendMerger, 0, 0);
  venueSendMidGain.connect(venueSendMerger, 0, 1);
  sideBus.connect(venueSendSideGain);
  venueSendSideGain.connect(venueSideToL);
  venueSendSideGain.connect(venueSideToR);
  venueSideToL.connect(venueSendMerger, 0, 0);
  venueSideToR.connect(venueSendMerger, 0, 1);
  venueSendMerger.connect(venueSendHp);
  venueSendHp.connect(venueSendLp);

  // -------------------------------------------------------------------------
  // Stage 3: Real-Time 2D Ray-Traced Binaural Early Reflections through
  //          3-Stage Coprime All-Pass Diffusers
  // -------------------------------------------------------------------------
  const erWallLp = track(ctx.createBiquadFilter());
  erWallLp.type = 'lowpass';
  erWallLp.frequency.value = 3900;
  erWallLp.Q.value = 0; // 0 dB flat Butterworth
  const erSplitter = track(ctx.createChannelSplitter(2));
  venueSendLp.connect(erWallLp);
  erWallLp.connect(erSplitter);

  const erBusL = track(ctx.createGain());
  const erBusR = track(ctx.createGain());
  erBusL.gain.value = 1;
  erBusR.gain.value = 1;
  const erDiffuserL = createAllPassDiffuserChain(
    ctx,
    [347, 941, 2381],
    [0.78, 0.92, 1.06],
    track
  );
  const erDiffuserR = createAllPassDiffuserChain(
    ctx,
    [389, 1063, 2617],
    [0.8, 0.95, 1.08],
    track
  );
  erBusL.connect(erDiffuserL.input);
  erDiffuserL.output.connect(activeBusMerger, 0, 0);
  erBusR.connect(erDiffuserR.input);
  erDiffuserR.output.connect(activeBusMerger, 0, 1);

  // Left Wing Wall/Bowl Tap (binaural: strong L + 0.42ms ITD cross to R)
  const erLeftMixL = track(ctx.createGain());
  const erLeftMixR = track(ctx.createGain());
  erLeftMixL.gain.value = 0.78;
  erLeftMixR.gain.value = 0.22;
  const erLeftDelay = track(ctx.createDelay(0.25));
  erLeftDelay.delayTime.value = 0.024;
  const erLeftContraItd = track(ctx.createDelay(0.01));
  erLeftContraItd.delayTime.value = 0.00042;
  const erLeftGainL = track(ctx.createGain());
  const erLeftGainR = track(ctx.createGain());
  erLeftGainL.gain.value = 0;
  erLeftGainR.gain.value = 0;

  erSplitter.connect(erLeftMixL, 0);
  erSplitter.connect(erLeftMixR, 1);
  erLeftMixL.connect(erLeftDelay);
  erLeftMixR.connect(erLeftDelay);
  erLeftDelay.connect(erLeftGainL);
  erLeftGainL.connect(erBusL);
  erLeftDelay.connect(erLeftContraItd);
  erLeftContraItd.connect(erLeftGainR);
  erLeftGainR.connect(erBusR);

  // Right Wing Wall/Bowl Tap (binaural: strong R + 0.42ms ITD cross to L)
  const erRightMixR = track(ctx.createGain());
  const erRightMixL = track(ctx.createGain());
  erRightMixR.gain.value = 0.78;
  erRightMixL.gain.value = 0.22;
  const erRightDelay = track(ctx.createDelay(0.25));
  erRightDelay.delayTime.value = 0.026;
  const erRightContraItd = track(ctx.createDelay(0.01));
  erRightContraItd.delayTime.value = 0.00042;
  const erRightGainL = track(ctx.createGain());
  const erRightGainR = track(ctx.createGain());
  erRightGainL.gain.value = 0;
  erRightGainR.gain.value = 0;

  erSplitter.connect(erRightMixR, 1);
  erSplitter.connect(erRightMixL, 0);
  erRightMixR.connect(erRightDelay);
  erRightMixL.connect(erRightDelay);
  erRightDelay.connect(erRightGainR);
  erRightGainR.connect(erBusR);
  erRightDelay.connect(erRightContraItd);
  erRightContraItd.connect(erRightGainL);
  erRightGainL.connect(erBusL);

  // Rear / Opposite Stand Tap
  const erRearDelayL = track(ctx.createDelay(0.25));
  const erRearDelayR = track(ctx.createDelay(0.25));
  erRearDelayL.delayTime.value = 0.042;
  erRearDelayR.delayTime.value = 0.045;
  const erRearGainL = track(ctx.createGain());
  const erRearGainR = track(ctx.createGain());
  erRearGainL.gain.value = 0;
  erRearGainR.gain.value = 0;
  erSplitter.connect(erRearDelayL, 0);
  erRearDelayL.connect(erRearGainL);
  erRearGainL.connect(erBusL);
  erSplitter.connect(erRearDelayR, 1);
  erRearDelayR.connect(erRearGainR);
  erRearGainR.connect(erBusR);

  // Overhead Truss / Dome / ETFE Canopy Tap
  const erCanopyDelayL = track(ctx.createDelay(0.25));
  const erCanopyDelayR = track(ctx.createDelay(0.25));
  erCanopyDelayL.delayTime.value = 0.036;
  erCanopyDelayR.delayTime.value = 0.0377;
  const erCanopyGainL = track(ctx.createGain());
  const erCanopyGainR = track(ctx.createGain());
  erCanopyGainL.gain.value = 0;
  erCanopyGainR.gain.value = 0;
  erSplitter.connect(erCanopyDelayL, 0);
  erCanopyDelayL.connect(erCanopyGainL);
  erCanopyGainL.connect(erBusL);
  erSplitter.connect(erCanopyDelayR, 1);
  erCanopyDelayR.connect(erCanopyGainR);
  erCanopyGainR.connect(erBusR);

  // -------------------------------------------------------------------------
  // Stage 4A: All-Pass Diffused Slapback + SoFi 3-Tier Wavefront Echo Cluster
  // -------------------------------------------------------------------------
  const slapSplitter = track(ctx.createChannelSplitter(2));
  const slapDelayL = track(ctx.createDelay(0.35));
  const slapDelayR = track(ctx.createDelay(0.35));
  slapDelayL.delayTime.value = 0.082;
  slapDelayR.delayTime.value = 0.098;

  const slapHpL = track(ctx.createBiquadFilter());
  slapHpL.type = 'highpass';
  slapHpL.frequency.value = 360;
  slapHpL.Q.value = 0; // 0 dB flat Butterworth
  const slapLpL = track(ctx.createBiquadFilter());
  slapLpL.type = 'lowpass';
  slapLpL.frequency.value = 2600;
  slapLpL.Q.value = 0; // 0 dB flat Butterworth

  const slapHpR = track(ctx.createBiquadFilter());
  slapHpR.type = 'highpass';
  slapHpR.frequency.value = 360;
  slapHpR.Q.value = 0; // 0 dB flat Butterworth
  const slapLpR = track(ctx.createBiquadFilter());
  slapLpR.type = 'lowpass';
  slapLpR.frequency.value = 2600;
  slapLpR.Q.value = 0; // 0 dB flat Butterworth

  const slapDiffuserL = createAllPassDiffuserChain(
    ctx,
    [311, 887, 2243],
    [0.82, 0.96, 1.1],
    track
  );
  const slapDiffuserR = createAllPassDiffuserChain(
    ctx,
    [353, 997, 2477],
    [0.84, 0.98, 1.12],
    track
  );

  const slapFbLtoR = track(ctx.createGain());
  const slapFbRtoL = track(ctx.createGain());
  slapFbLtoR.gain.value = 0;
  slapFbRtoL.gain.value = 0;
  const slapbackMixGainL = track(ctx.createGain());
  const slapbackMixGainR = track(ctx.createGain());
  slapbackMixGainL.gain.value = 0;
  slapbackMixGainR.gain.value = 0;

  // Shared sidechain ducking bus for slapback & stadium echoes (unity 1.0 when ducking is off)
  const echoDuckGainL = track(ctx.createGain());
  const echoDuckGainR = track(ctx.createGain());
  echoDuckGainL.gain.value = 1;
  echoDuckGainR.gain.value = 1;
  echoDuckGainL.connect(activeBusMerger, 0, 0);
  echoDuckGainR.connect(activeBusMerger, 0, 1);

  venueSendLp.connect(slapSplitter);
  slapSplitter.connect(slapDelayL, 0);
  slapDelayL.connect(slapHpL);
  slapHpL.connect(slapLpL);
  slapLpL.connect(slapDiffuserL.input);
  slapDiffuserL.output.connect(slapbackMixGainR);
  slapbackMixGainR.connect(echoDuckGainR);
  slapDiffuserL.output.connect(slapFbLtoR);
  slapFbLtoR.connect(slapDelayR);

  slapSplitter.connect(slapDelayR, 1);
  slapDelayR.connect(slapHpR);
  slapHpR.connect(slapLpR);
  slapLpR.connect(slapDiffuserR.input);
  slapDiffuserR.output.connect(slapbackMixGainL);
  slapbackMixGainL.connect(echoDuckGainL);
  slapDiffuserR.output.connect(slapFbRtoL);
  slapFbRtoL.connect(slapDelayL);

  // 3-Tier SoFi Stadium All-Pass Diffused Wavefront Echo Network (115..255ms)
  const stEchoHp = track(ctx.createBiquadFilter());
  stEchoHp.type = 'highpass';
  stEchoHp.frequency.value = 360;
  stEchoHp.Q.value = 0; // 0 dB flat Butterworth
  const stEchoLp = track(ctx.createBiquadFilter());
  stEchoLp.type = 'lowpass';
  stEchoLp.frequency.value = 2450;
  stEchoLp.Q.value = 0; // 0 dB flat Butterworth
  const stEchoSplitter = track(ctx.createChannelSplitter(2));
  const stEchoSumL = track(ctx.createGain());
  const stEchoSumR = track(ctx.createGain());
  stEchoSumL.gain.value = 1;
  stEchoSumR.gain.value = 1;

  const stTap1DelayL = track(ctx.createDelay(0.35));
  const stTap1DelayR = track(ctx.createDelay(0.35));
  const stTap2DelayL = track(ctx.createDelay(0.35));
  const stTap2DelayR = track(ctx.createDelay(0.35));
  const stTap3DelayL = track(ctx.createDelay(0.35));
  const stTap3DelayR = track(ctx.createDelay(0.35));
  stTap1DelayL.delayTime.value = 0.122;
  stTap1DelayR.delayTime.value = 0.134;
  stTap2DelayL.delayTime.value = 0.172;
  stTap2DelayR.delayTime.value = 0.186;
  stTap3DelayL.delayTime.value = 0.218;
  stTap3DelayR.delayTime.value = 0.232;

  const stTap1GainL = track(ctx.createGain());
  const stTap1GainR = track(ctx.createGain());
  stTap1GainL.gain.value = 0.48;
  stTap1GainR.gain.value = 0.48;
  const stTap2GainL = track(ctx.createGain());
  const stTap2GainR = track(ctx.createGain());
  stTap2GainL.gain.value = 0.34;
  stTap2GainR.gain.value = 0.34;
  const stTap3GainL = track(ctx.createGain());
  const stTap3GainR = track(ctx.createGain());
  stTap3GainL.gain.value = 0.22;
  stTap3GainR.gain.value = 0.22;

  const stFbLtoR = track(ctx.createGain());
  const stFbRtoL = track(ctx.createGain());
  stFbLtoR.gain.value = 0;
  stFbRtoL.gain.value = 0;
  const stFbLpL = track(ctx.createBiquadFilter());
  const stFbLpR = track(ctx.createBiquadFilter());
  stFbLpL.type = 'lowpass';
  stFbLpR.type = 'lowpass';
  stFbLpL.frequency.value = 1850;
  stFbLpR.frequency.value = 1850;
  stFbLpL.Q.value = 0; // 0 dB flat Butterworth
  stFbLpR.Q.value = 0; // 0 dB flat Butterworth
  const stFbApL = track(ctx.createBiquadFilter());
  const stFbApR = track(ctx.createBiquadFilter());
  stFbApL.type = 'allpass';
  stFbApR.type = 'allpass';
  stFbApL.frequency.value = 613;
  stFbApR.frequency.value = 709;
  stFbApL.Q.value = 0.92;
  stFbApR.Q.value = 0.92;

  const stEchoDiffuserL = createAllPassDiffuserChain(
    ctx,
    [347, 941, 2381],
    [0.85, 1.0, 1.15],
    track
  );
  const stEchoDiffuserR = createAllPassDiffuserChain(
    ctx,
    [389, 1063, 2617],
    [0.88, 1.04, 1.15],
    track
  );

  const stEchoMixGainL = track(ctx.createGain());
  const stEchoMixGainR = track(ctx.createGain());
  stEchoMixGainL.gain.value = 0;
  stEchoMixGainR.gain.value = 0;

  venueSendLp.connect(stEchoHp);
  stEchoHp.connect(stEchoLp);
  stEchoLp.connect(stEchoSplitter);

  // Tier 1: Oculus / Delay-Tower Bounce (direct L/R)
  stEchoSplitter.connect(stTap1DelayL, 0);
  stTap1DelayL.connect(stTap1GainL);
  stTap1GainL.connect(stEchoSumL);
  stEchoSplitter.connect(stTap1DelayR, 1);
  stTap1DelayR.connect(stTap1GainR);
  stTap1GainR.connect(stEchoSumR);

  // Tier 2: Opposite Bowl Concrete Riser (all-pass dispersed cross-coupled regeneration)
  stEchoSplitter.connect(stTap2DelayL, 0);
  stTap2DelayL.connect(stTap2GainL);
  stTap2GainL.connect(stEchoSumR);
  stTap2DelayL.connect(stFbLpL);
  stFbLpL.connect(stFbApL);
  stFbApL.connect(stFbLtoR);
  stFbLtoR.connect(stTap2DelayR);

  stEchoSplitter.connect(stTap2DelayR, 1);
  stTap2DelayR.connect(stTap2GainR);
  stTap2GainR.connect(stEchoSumL);
  stTap2DelayR.connect(stFbLpR);
  stFbLpR.connect(stFbApR);
  stFbApR.connect(stFbRtoL);
  stFbRtoL.connect(stTap2DelayL);

  // Tier 3: Far SoFi Endzone / 58m Canopy Return
  stEchoSplitter.connect(stTap3DelayL, 0);
  stTap3DelayL.connect(stTap3GainL);
  stTap3GainL.connect(stEchoSumL);
  stEchoSplitter.connect(stTap3DelayR, 1);
  stTap3DelayR.connect(stTap3GainR);
  stTap3GainR.connect(stEchoSumR);

  stEchoSumL.connect(stEchoDiffuserL.input);
  stEchoDiffuserL.output.connect(stEchoMixGainL);
  stEchoMixGainL.connect(echoDuckGainL);
  stEchoSumR.connect(stEchoDiffuserR.input);
  stEchoDiffuserR.output.connect(stEchoMixGainR);
  stEchoMixGainR.connect(echoDuckGainR);

  // -------------------------------------------------------------------------
  // Stage 4B: Venue Stereo Convolver Reverb (normalize = false) + Pre-Delay +
  //           Post Warmth + Dynamic Ducker + Open-Bowl Parallax
  // -------------------------------------------------------------------------
  const reverbPreDelay = track(ctx.createDelay(0.12));
  reverbPreDelay.delayTime.value = 0;
  const convolver = track(ctx.createConvolver());
  convolver.normalize = false;
  const reverbPostWarmth = track(ctx.createBiquadFilter());
  reverbPostWarmth.type = 'highshelf';
  reverbPostWarmth.frequency.value = 3800;
  reverbPostWarmth.gain.value = 0;
  const reverbWetGain = track(ctx.createGain());
  reverbWetGain.gain.value = 0;
  const reverbDuckGain = track(ctx.createGain());
  reverbDuckGain.gain.value = 1;
  const reverbOutSplitter = track(ctx.createChannelSplitter(2));
  const reverbPanGainL = track(ctx.createGain());
  const reverbPanGainR = track(ctx.createGain());
  reverbPanGainL.gain.value = 1;
  reverbPanGainR.gain.value = 1;

  venueSendLp.connect(reverbPreDelay);
  reverbPreDelay.connect(convolver);
  convolver.connect(reverbPostWarmth);
  reverbPostWarmth.connect(reverbWetGain);
  reverbWetGain.connect(reverbDuckGain);
  reverbDuckGain.connect(reverbOutSplitter);
  reverbOutSplitter.connect(reverbPanGainL, 0);
  reverbPanGainL.connect(activeBusMerger, 0, 0);
  reverbOutSplitter.connect(reverbPanGainR, 1);
  reverbPanGainR.connect(activeBusMerger, 0, 1);

  // -------------------------------------------------------------------------
  // Stage 5: Venue-Specific Crowd Chain + 2D Elevation & Surround Spatializer
  // -------------------------------------------------------------------------
  const crowdInputBus = track(ctx.createGain());
  crowdInputBus.gain.value = 1;

  const crowdHp = track(ctx.createBiquadFilter());
  crowdHp.type = 'highpass';
  crowdHp.frequency.value = 150;
  crowdHp.Q.value = 0; // 0 dB flat Butterworth

  const crowdLp = track(ctx.createBiquadFilter());
  crowdLp.type = 'lowpass';
  crowdLp.frequency.value = 4900;
  crowdLp.Q.value = 0; // 0 dB flat Butterworth

  const crowdSplitter = track(ctx.createChannelSplitter(2));
  const crowdMidL = track(ctx.createGain());
  const crowdMidR = track(ctx.createGain());
  crowdMidL.gain.value = 0.5;
  crowdMidR.gain.value = 0.5;
  const crowdMidBus = track(ctx.createGain());
  crowdMidBus.gain.value = 1;

  const crowdSideL = track(ctx.createGain());
  const crowdSideR = track(ctx.createGain());
  crowdSideL.gain.value = 0.5;
  crowdSideR.gain.value = -0.5;
  const crowdSideGain = track(ctx.createGain());
  crowdSideGain.gain.value = 1;
  const crowdSideToL = track(ctx.createGain());
  const crowdSideToR = track(ctx.createGain());
  crowdSideToL.gain.value = 1;
  crowdSideToR.gain.value = -1;

  const crowdOutL = track(ctx.createGain());
  const crowdOutR = track(ctx.createGain());
  const crowdPanGainL = track(ctx.createGain());
  const crowdPanGainR = track(ctx.createGain());
  crowdPanGainL.gain.value = 1;
  crowdPanGainR.gain.value = 1;
  const crowdMerger = track(ctx.createChannelMerger(2));

  const crowdGain = track(ctx.createGain());
  crowdGain.gain.value = 0;

  crowdInputBus.connect(crowdHp);
  crowdHp.connect(crowdLp);
  crowdLp.connect(crowdSplitter);
  crowdSplitter.connect(crowdMidL, 0);
  crowdSplitter.connect(crowdMidR, 1);
  crowdMidL.connect(crowdMidBus);
  crowdMidR.connect(crowdMidBus);
  crowdSplitter.connect(crowdSideL, 0);
  crowdSplitter.connect(crowdSideR, 1);
  crowdSideL.connect(crowdSideGain);
  crowdSideR.connect(crowdSideGain);

  crowdMidBus.connect(crowdOutL);
  crowdMidBus.connect(crowdOutR);
  crowdSideGain.connect(crowdSideToL);
  crowdSideGain.connect(crowdSideToR);
  crowdSideToL.connect(crowdOutL);
  crowdSideToR.connect(crowdOutR);

  crowdOutL.connect(crowdPanGainL);
  crowdOutR.connect(crowdPanGainR);
  crowdPanGainL.connect(crowdMerger, 0, 0);
  crowdPanGainR.connect(crowdMerger, 0, 1);
  crowdMerger.connect(crowdGain);

  // Active bus -> optional transparent safety limiter -> wetOutGain -> sumNode
  // (Bypass branch never traverses the safety limiter!)
  let safetyLimiter: DynamicsCompressorNode | null = null;
  if (options.enableSafetyLimiter) {
    const preLimiterMix = track(ctx.createGain());
    preLimiterMix.gain.value = 1;
    activeBus.connect(preLimiterMix);
    if (options.routeCrowdThroughLimiter) {
      crowdGain.connect(preLimiterMix);
    } else if (crowdDestination) {
      crowdGain.connect(crowdDestination);
    }
    safetyLimiter = track(ctx.createDynamicsCompressor());
    safetyLimiter.threshold.value = -1.5;
    safetyLimiter.knee.value = 8;
    safetyLimiter.ratio.value = 10;
    safetyLimiter.attack.value = 0.003;
    safetyLimiter.release.value = 0.14;
    preLimiterMix.connect(safetyLimiter);
    safetyLimiter.connect(wetOutGain);
  } else {
    activeBus.connect(wetOutGain);
    if (options.routeCrowdThroughLimiter) {
      crowdGain.connect(wetOutGain);
    } else if (crowdDestination) {
      crowdGain.connect(crowdDestination);
    }
  }
  wetOutGain.connect(sumNode);

  // Post-sum bit-transparent energy analyser -> outputNode
  let energyAnalyser: AnalyserNode | null = null;
  if (options.enableAnalysers) {
    energyAnalyser = track(ctx.createAnalyser());
    energyAnalyser.fftSize = 256;
    energyAnalyser.smoothingTimeConstant = 0.65;
    sumNode.connect(energyAnalyser);
    energyAnalyser.connect(outputNode);
  } else {
    sumNode.connect(outputNode);
  }

  return {
    allNodes,
    bypassGain,
    activeInGain,
    wetOutGain,
    headroomGain,
    subsonicHp,
    subWallFilter,
    chestBodyFilter,
    mudCutFilter,
    hornPresenceFilter,
    delayRingFilter,
    airAbsorptionFilter,
    paOffAxisLp,
    paSatDryGain,
    paSatWetGain,
    midDirectGain,
    sideBassAnchorFilter,
    sideGain,
    frontPinnaHp,
    frontPinnaLp,
    frontArrivalGain,
    frontDelayL,
    frontDelayR,
    directDelayL,
    directDelayR,
    headShadowL,
    headShadowR,
    headShadowLpL,
    headShadowLpR,
    directIldGainL,
    directIldGainR,
    venueSendMidGain,
    venueSendSideGain,
    venueSendHp,
    venueSendLp,
    erWallLp,
    erLeftDelay,
    erLeftGainL,
    erLeftGainR,
    erRightDelay,
    erRightGainL,
    erRightGainR,
    erRearDelayL,
    erRearDelayR,
    erRearGainL,
    erRearGainR,
    erCanopyDelayL,
    erCanopyDelayR,
    erCanopyGainL,
    erCanopyGainR,
    slapDelayL,
    slapDelayR,
    slapHpL,
    slapLpL,
    slapHpR,
    slapLpR,
    slapFbLtoR,
    slapFbRtoL,
    slapbackMixGainL,
    slapbackMixGainR,
    stEchoHp,
    stEchoLp,
    stTap1DelayL,
    stTap1DelayR,
    stTap2DelayL,
    stTap2DelayR,
    stTap3DelayL,
    stTap3DelayR,
    stFbLtoR,
    stFbRtoL,
    stFbLpL,
    stFbLpR,
    stEchoMixGainL,
    stEchoMixGainR,
    reverbPreDelay,
    convolver,
    reverbPostWarmth,
    reverbWetGain,
    reverbDuckGain,
    echoDuckGainL,
    echoDuckGainR,
    reverbPanGainL,
    reverbPanGainR,
    dryEnergyAnalyser,
    energyAnalyser,
    crowdInputBus,
    crowdHp,
    crowdLp,
    crowdSideGain,
    crowdPanGainL,
    crowdPanGainR,
    crowdGain,
    safetyLimiter,
  };
}

/** 将完整 7 级静态参数一次性写入离线 AudioParam（t = 0） */
function applyConcertDspParamsStaticAtZero(
  g: Concert7StageGraphNodes,
  dsp: ConcertDspParams
): void {
  const set0 = (param: AudioParam, value: number) => {
    const safe = Number.isFinite(value) ? value : 0;
    param.setValueAtTime(safe, 0);
  };

  // Stage 0
  set0(g.bypassGain.gain, dsp.bypassGain);
  set0(g.activeInGain.gain, dsp.activeGain);
  set0(g.wetOutGain.gain, dsp.activeGain);

  // Stage 1
  set0(g.headroomGain.gain, dsp.pa.headroomLinear);
  set0(g.subsonicHp.frequency, dsp.pa.subsonicHpfHz);
  set0(g.subWallFilter.frequency, dsp.pa.subWallHz);
  set0(g.subWallFilter.Q, dsp.pa.subWallQ);
  set0(g.subWallFilter.gain, dsp.pa.subWallDb);
  set0(g.chestBodyFilter.frequency, dsp.pa.chestBodyHz);
  set0(g.chestBodyFilter.Q, dsp.pa.chestBodyQ);
  set0(g.chestBodyFilter.gain, dsp.pa.chestBodyDb);
  set0(g.mudCutFilter.frequency, dsp.pa.mudCutHz);
  set0(g.mudCutFilter.Q, dsp.pa.mudCutQ);
  set0(g.mudCutFilter.gain, dsp.pa.mudCutDb);
  set0(g.hornPresenceFilter.frequency, dsp.pa.hornPresenceHz);
  set0(g.hornPresenceFilter.Q, dsp.pa.hornPresenceQ);
  set0(g.hornPresenceFilter.gain, dsp.pa.hornPresenceDb);
  set0(g.delayRingFilter.frequency, dsp.pa.delayRingPresenceHz);
  set0(g.delayRingFilter.Q, dsp.pa.delayRingPresenceQ);
  set0(g.delayRingFilter.gain, dsp.pa.delayRingPresenceDb);
  set0(g.airAbsorptionFilter.frequency, dsp.pa.airAbsorptionHz);
  set0(g.airAbsorptionFilter.gain, dsp.pa.airAbsorptionDb);
  set0(g.paOffAxisLp.frequency, dsp.pa.offAxisLpHz);
  set0(g.paSatDryGain.gain, 1 - dsp.pa.warmthDrive);
  set0(g.paSatWetGain.gain, dsp.pa.warmthDrive);

  // Stage 2
  set0(g.midDirectGain.gain, dsp.stage.midDirectGain);
  set0(g.sideBassAnchorFilter.frequency, dsp.stage.sideBassAnchorHz);
  set0(g.sideBassAnchorFilter.gain, dsp.stage.sideBassAnchorDb);
  set0(g.sideGain.gain, dsp.stage.sideWidth);
  set0(g.frontPinnaHp.frequency, dsp.stage.frontPinnaHpHz);
  set0(g.frontPinnaLp.frequency, dsp.stage.frontPinnaLpHz);
  set0(g.frontArrivalGain.gain, dsp.stage.frontArrivalGain);
  set0(g.frontDelayL.delayTime, dsp.stage.frontArrivalLeftSec);
  set0(g.frontDelayR.delayTime, dsp.stage.frontArrivalRightSec);

  set0(g.directDelayL.delayTime, dsp.binaural.directDelayLeftSec);
  set0(g.directDelayR.delayTime, dsp.binaural.directDelayRightSec);
  set0(g.headShadowL.frequency, dsp.binaural.headShadowFreqHz);
  set0(g.headShadowR.frequency, dsp.binaural.headShadowFreqHz);
  set0(g.headShadowL.gain, dsp.binaural.headShadowLeftDb);
  set0(g.headShadowR.gain, dsp.binaural.headShadowRightDb);
  set0(g.headShadowLpL.frequency, dsp.binaural.headShadowLpLeftHz);
  set0(g.headShadowLpR.frequency, dsp.binaural.headShadowLpRightHz);
  set0(g.directIldGainL.gain, dsp.binaural.directIldGainLeft);
  set0(g.directIldGainR.gain, dsp.binaural.directIldGainRight);

  // Dragonfly M/S Venue Send
  set0(g.venueSendMidGain.gain, dsp.stage.venueSendMidGain);
  set0(g.venueSendSideGain.gain, dsp.stage.venueSendSideGain);
  set0(g.venueSendHp.frequency, dsp.stage.venueSendHpHz);
  set0(g.venueSendLp.frequency, dsp.stage.venueSendLpHz);

  // Stage 3
  const er = dsp.earlyReflections;
  set0(g.erWallLp.frequency, er.wallAbsorptionLpHz);
  set0(g.erLeftDelay.delayTime, er.leftWallDelaySec);
  set0(g.erRightDelay.delayTime, er.rightWallDelaySec);
  set0(g.erRearDelayL.delayTime, er.rearWallDelayLeftSec);
  set0(g.erRearDelayR.delayTime, er.rearWallDelayRightSec);
  set0(g.erCanopyDelayL.delayTime, er.canopyDelaySec);
  set0(g.erCanopyDelayR.delayTime, er.canopyDelaySec + 0.0017);
  set0(g.erLeftGainL.gain, er.leftWallGainL);
  set0(g.erLeftGainR.gain, er.leftWallGainR);
  set0(g.erRightGainL.gain, er.rightWallGainL);
  set0(g.erRightGainR.gain, er.rightWallGainR);
  set0(g.erRearGainL.gain, er.rearWallGainL);
  set0(g.erRearGainR.gain, er.rearWallGainR);
  set0(g.erCanopyGainL.gain, er.canopyGainL);
  set0(g.erCanopyGainR.gain, er.canopyGainR);

  // Stage 4A
  set0(g.slapDelayL.delayTime, dsp.slapback.delayLeftSec);
  set0(g.slapDelayR.delayTime, dsp.slapback.delayRightSec);
  set0(g.slapHpL.frequency, dsp.slapback.hpfHz);
  set0(g.slapHpR.frequency, dsp.slapback.hpfHz);
  set0(g.slapLpL.frequency, dsp.slapback.lpfHz);
  set0(g.slapLpR.frequency, dsp.slapback.lpfHz);
  set0(g.slapFbLtoR.gain, dsp.slapback.feedback);
  set0(g.slapFbRtoL.gain, dsp.slapback.feedback);
  set0(g.slapbackMixGainL.gain, dsp.slapback.mixGainLeft);
  set0(g.slapbackMixGainR.gain, dsp.slapback.mixGainRight);

  const se = dsp.stadiumEcho;
  set0(g.stEchoHp.frequency, se.hpfHz);
  set0(g.stEchoLp.frequency, se.lpfHz);
  const stFbLpHz =
    dsp.profile === 'classic'
      ? 1850
      : Math.round(Math.max(1850, Math.min(2450, se.lpfHz * 0.88)));
  set0(g.stFbLpL.frequency, stFbLpHz);
  set0(g.stFbLpR.frequency, stFbLpHz);
  set0(g.stTap1DelayL.delayTime, se.tap1LeftSec);
  set0(g.stTap1DelayR.delayTime, se.tap1RightSec);
  set0(g.stTap2DelayL.delayTime, se.tap2LeftSec);
  set0(g.stTap2DelayR.delayTime, se.tap2RightSec);
  set0(g.stTap3DelayL.delayTime, se.tap3LeftSec);
  set0(g.stTap3DelayR.delayTime, se.tap3RightSec);
  set0(g.stFbLtoR.gain, se.feedback);
  set0(g.stFbRtoL.gain, se.feedback);
  set0(g.stEchoMixGainL.gain, se.mixGainLeft);
  set0(g.stEchoMixGainR.gain, se.mixGainRight);

  // Stage 4B
  set0(g.reverbPreDelay.delayTime, dsp.reverb.extraPreDelaySec);
  set0(g.reverbPostWarmth.frequency, dsp.reverb.postWarmthHz);
  set0(g.reverbPostWarmth.gain, dsp.reverb.postWarmthDb);
  set0(g.reverbWetGain.gain, dsp.reverb.wetGain);
  set0(g.reverbDuckGain.gain, 1);
  set0(g.echoDuckGainL.gain, 1);
  set0(g.echoDuckGainR.gain, 1);
  set0(g.reverbPanGainL.gain, dsp.reverb.wetPanGainLeft);
  set0(g.reverbPanGainR.gain, dsp.reverb.wetPanGainRight);

  // Stage 5
  set0(g.crowdHp.frequency, dsp.crowd.hpHz);
  set0(g.crowdLp.frequency, dsp.crowd.lpHz);
  set0(g.crowdSideGain.gain, dsp.crowd.stereoWidth);
  set0(g.crowdPanGainL.gain, 1 - dsp.crowd.panBias);
  set0(g.crowdPanGainR.gain, 1 + dsp.crowd.panBias);
  set0(g.crowdGain.gain, 0);
}

// ---------------------------------------------------------------------------
// 1. ConcertWebAudioSubgraph — 底层模块化七级全通扩散实时子图控制器
// ---------------------------------------------------------------------------

export class ConcertWebAudioSubgraph {
  private readonly ctx: AudioContext;
  private readonly anchorParam: ConcertAudioParamAnchorFn;
  private readonly nodes: Concert7StageGraphNodes;
  private readonly autoTimerIntervalMs: number;
  private disposed = false;

  private readonly irCache = new Map<string, AudioBuffer>();
  private readonly irPending = new Map<string, Promise<AudioBuffer>>();
  private irSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private irSwapSeq = 0;

  private readonly dryEnergyBuffer: Float32Array<ArrayBuffer>;
  private readonly energyBuffer: Float32Array<ArrayBuffer>;

  private readonly crowdBufferCache = new Map<ConcertVenueId, AudioBuffer>();
  private readonly crowdBufferPending = new Map<
    ConcertVenueId,
    Promise<AudioBuffer>
  >();
  private crowdSource: AudioBufferSourceNode | null = null;
  private crowdSourceVenue: ConcertVenueId | null = null;
  private crowdStopTimer: ReturnType<typeof setTimeout> | null = null;
  private crowdSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private crowdSwapSeq = 0;

  private crowdDynamicState: ConcertCrowdDynamicState = {
    smoothedEnergy: 0.14,
    baselineEnergy: 0.16,
    onsetBoost: 0,
  };
  private reverbDuckerState: ConcertReverbDuckerState = {
    fastEnergy: 0,
    phraseEnergy: 0,
    reverbGainMult: 1,
    echoGainMult: 1,
  };
  private lastCrowdLpScale = 0.55;
  private lastReactiveResult: ConcertCrowdReactiveResult = {
    gain: 0,
    surgeMultiplier: 1,
    energyNorm: 0,
    lpCutoffScale: 0.45,
  };
  private dynamicTimer: ReturnType<typeof setInterval> | null = null;
  private lastDynamicTickMs = 0;

  private lastSettings: ConcertModeSettings | null = null;
  private lastMasterBypassed = false;
  private lastMusicPlaying = false;
  private lastTelemetry: ConcertSeatTelemetry | null = null;

  constructor(
    ctx: AudioContext,
    inputNode: AudioNode,
    outputNode: AudioNode,
    crowdDestination: AudioNode,
    anchorParam: ConcertAudioParamAnchorFn = defaultAnchorParam,
    options: ConcertWebAudioSubgraphOptions = {}
  ) {
    this.ctx = ctx;
    this.anchorParam = anchorParam;
    this.autoTimerIntervalMs =
      typeof options.autoTimerIntervalMs === 'number' &&
      Number.isFinite(options.autoTimerIntervalMs)
        ? Math.max(0, options.autoTimerIntervalMs)
        : 25;

    this.nodes = buildConcert7StageNodes(
      ctx,
      inputNode,
      outputNode,
      crowdDestination,
      {
        enableSafetyLimiter: Boolean(options.enableSafetyLimiter),
        routeCrowdThroughLimiter: Boolean(options.routeCrowdThroughLimiter),
        enableAnalysers: true,
        externalDryAnalyser: options.externalDryAnalyser ?? null,
      }
    );

    const dryFft = this.nodes.dryEnergyAnalyser?.fftSize ?? 256;
    this.dryEnergyBuffer = new Float32Array(new ArrayBuffer(dryFft * 4));
    const postFft = this.nodes.energyAnalyser?.fftSize ?? 256;
    this.energyBuffer = new Float32Array(new ArrayBuffer(postFft * 4));
  }

  private setSmooth(
    param: AudioParam,
    value: number,
    now: number,
    tau: number,
    immediate: boolean,
    fallback = 0
  ): void {
    const safeVal = Number.isFinite(value) ? value : fallback;
    try {
      this.anchorParam(param, now, fallback);
      if (immediate) {
        param.setValueAtTime(safeVal, now);
      } else {
        param.setTargetAtTime(safeVal, now, tau);
      }
    } catch {
      param.value = safeVal;
    }
  }

  private getIrCacheKey(
    venue: ConcertVenueId,
    profile: ConcertAcousticProfile
  ): string {
    return `${venue}:${profile}`;
  }

  public ensureVenueIrAsync(
    venue: ConcertVenueId,
    profile: ConcertAcousticProfile
  ): Promise<AudioBuffer> {
    const key = this.getIrCacheKey(venue, profile);
    const cached = this.irCache.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = this.irPending.get(key);
    if (existing) return existing;

    const promise = synthesizeConcertVenueImpulseAsync(venue, this.ctx.sampleRate, {
      profile,
      sliceBudgetMs: 1.5,
      allowYield: true,
    })
      .then((ir) => {
        const buffer = this.ctx.createBuffer(2, ir.left.length, ir.sampleRate);
        buffer.getChannelData(0).set(ir.left);
        buffer.getChannelData(1).set(ir.right);
        if (!this.disposed) {
          this.irCache.set(key, buffer);
        }
        return buffer;
      })
      .finally(() => {
        if (this.irPending.get(key) === promise) {
          this.irPending.delete(key);
        }
      });
    this.irPending.set(key, promise);
    return promise;
  }

  public ensureVenueCrowdBufferAsync(
    venue: ConcertVenueId
  ): Promise<AudioBuffer> {
    const cached = this.crowdBufferCache.get(venue);
    if (cached) return Promise.resolve(cached);
    const existing = this.crowdBufferPending.get(venue);
    if (existing) return existing;

    const promise = synthesizeConcertCrowdSamplesAsync(this.ctx.sampleRate, {
      venue,
      sliceBudgetMs: 1.5,
      allowYield: true,
    })
      .then((crowd) => {
        let buffer: AudioBuffer;
        try {
          buffer = this.ctx.createBuffer(2, crowd.left.length, crowd.sampleRate);
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        } catch {
          buffer = this.ctx.createBuffer(
            2,
            crowd.left.length,
            this.ctx.sampleRate
          );
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        }
        if (!this.disposed) {
          this.crowdBufferCache.set(venue, buffer);
        }
        return buffer;
      })
      .finally(() => {
        if (this.crowdBufferPending.get(venue) === promise) {
          this.crowdBufferPending.delete(venue);
        }
      });
    this.crowdBufferPending.set(venue, promise);
    return promise;
  }

  /** 预热指定场馆+风格的脉冲响应 IR 与对应场馆 14s 真实人声声浪缓冲 */
  public async prewarmVenue(
    venue: ConcertVenueId,
    profile: ConcertAcousticProfile = 'classic'
  ): Promise<void> {
    if (this.disposed) return;
    const [ir] = await Promise.all([
      this.ensureVenueIrAsync(venue, profile),
      this.ensureVenueCrowdBufferAsync(venue),
    ]);
    if (this.disposed || !this.lastSettings) return;
    const liveDsp = computeConcertDspParams(
      this.lastSettings,
      this.lastMasterBypassed,
      this.lastTelemetry
    );
    if (
      liveDsp.active &&
      liveDsp.venue === venue &&
      liveDsp.profile === profile &&
      this.nodes.convolver.buffer === null
    ) {
      this.swapConvolverBufferSmoothly(ir, liveDsp.reverb.wetGain, true);
    }
  }

  private swapConvolverBufferSmoothly(
    ir: AudioBuffer,
    targetWetGain: number,
    immediate: boolean
  ): void {
    if (this.disposed) return;
    if (this.irSwapTimer !== null) {
      globalThis.clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }

    const g = this.nodes;
    const now = this.ctx.currentTime;
    const currentWet = g.reverbWetGain.gain.value;
    const needsSwap = g.convolver.buffer !== ir;

    if (
      needsSwap &&
      !immediate &&
      g.convolver.buffer !== null &&
      currentWet > 0.01
    ) {
      const seq = ++this.irSwapSeq;
      try {
        this.anchorParam(g.reverbWetGain.gain, now, currentWet);
        g.reverbWetGain.gain.linearRampToValueAtTime(0, now + 0.018);
      } catch {
        g.reverbWetGain.gain.value = 0;
      }
      this.irSwapTimer = globalThis.setTimeout(() => {
        this.irSwapTimer = null;
        if (this.disposed || seq !== this.irSwapSeq || !this.lastSettings) {
          return;
        }
        const liveDsp = computeConcertDspParams(
          this.lastSettings,
          this.lastMasterBypassed,
          this.lastTelemetry
        );
        if (!liveDsp.active) return;
        try {
          g.convolver.normalize = false;
          g.convolver.buffer = ir;
        } catch {
          // ignore
        }
        const tNow = this.ctx.currentTime;
        try {
          this.anchorParam(g.reverbWetGain.gain, tNow, 0);
          g.reverbWetGain.gain.linearRampToValueAtTime(
            liveDsp.reverb.wetGain,
            tNow + 0.032
          );
        } catch {
          g.reverbWetGain.gain.value = liveDsp.reverb.wetGain;
        }
      }, 20);
      return;
    }

    if (needsSwap) {
      try {
        g.convolver.normalize = false;
        g.convolver.buffer = ir;
      } catch {
        // ignore
      }
    }
    this.setSmooth(
      g.reverbWetGain.gain,
      targetWetGain,
      now,
      0.032,
      immediate,
      currentWet
    );
  }

  /**
   * 应用全部七级物理声学参数并采用无爆音 AudioParam 锚定平滑过渡。
   * 延时节点使用更柔和的 45..55ms 平滑时间常数，保证 2D 选座图实时拖拽 100% 丝滑无咔哒声。
   */
  public applySettings(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    immediate = false,
    overrideTau?: number,
    explicitTelemetry?: ConcertSeatTelemetry | null
  ): ConcertDspParams {
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;

    const dsp = computeConcertDspParams(
      settings,
      masterBypassed,
      explicitTelemetry
    );
    if (this.disposed) return dsp;

    const g = this.nodes;
    const now = this.ctx.currentTime;
    const tau = overrideTau ?? 0.032;
    const delayTau = overrideTau ? Math.max(overrideTau, 0.038) : 0.048;

    // Stage 0: True zero-phase parallel bypass
    this.setSmooth(g.bypassGain.gain, dsp.bypassGain, now, tau, immediate, 1);
    this.setSmooth(g.activeInGain.gain, dsp.activeGain, now, tau, immediate, 0);
    this.setSmooth(g.wetOutGain.gain, dsp.activeGain, now, tau, immediate, 0);

    // Stage 1: Venue-specific Line-Array PA EQ + Oculus Delay-Ring + Off-Axis LPF + Soft Saturation
    this.setSmooth(g.headroomGain.gain, dsp.pa.headroomLinear, now, tau, immediate, 1);
    this.setSmooth(g.subsonicHp.frequency, dsp.pa.subsonicHpfHz, now, tau, immediate, 36);
    this.setSmooth(g.subWallFilter.frequency, dsp.pa.subWallHz, now, tau, immediate, 54);
    this.setSmooth(g.subWallFilter.Q, dsp.pa.subWallQ, now, tau, immediate, 0.92);
    this.setSmooth(g.subWallFilter.gain, dsp.pa.subWallDb, now, tau, immediate, 0);
    this.setSmooth(g.chestBodyFilter.frequency, dsp.pa.chestBodyHz, now, tau, immediate, 125);
    this.setSmooth(g.chestBodyFilter.Q, dsp.pa.chestBodyQ, now, tau, immediate, 1.15);
    this.setSmooth(g.chestBodyFilter.gain, dsp.pa.chestBodyDb, now, tau, immediate, 0);
    this.setSmooth(g.mudCutFilter.frequency, dsp.pa.mudCutHz, now, tau, immediate, 245);
    this.setSmooth(g.mudCutFilter.Q, dsp.pa.mudCutQ, now, tau, immediate, 1.2);
    this.setSmooth(g.mudCutFilter.gain, dsp.pa.mudCutDb, now, tau, immediate, 0);
    this.setSmooth(g.hornPresenceFilter.frequency, dsp.pa.hornPresenceHz, now, tau, immediate, 3150);
    this.setSmooth(g.hornPresenceFilter.Q, dsp.pa.hornPresenceQ, now, tau, immediate, 0.9);
    this.setSmooth(g.hornPresenceFilter.gain, dsp.pa.hornPresenceDb, now, tau, immediate, 0);
    this.setSmooth(g.delayRingFilter.frequency, dsp.pa.delayRingPresenceHz, now, tau, immediate, 4300);
    this.setSmooth(g.delayRingFilter.Q, dsp.pa.delayRingPresenceQ, now, tau, immediate, 0.82);
    this.setSmooth(g.delayRingFilter.gain, dsp.pa.delayRingPresenceDb, now, tau, immediate, 0);
    this.setSmooth(g.airAbsorptionFilter.frequency, dsp.pa.airAbsorptionHz, now, tau, immediate, 9500);
    this.setSmooth(g.airAbsorptionFilter.gain, dsp.pa.airAbsorptionDb, now, tau, immediate, 0);
    this.setSmooth(g.paOffAxisLp.frequency, dsp.pa.offAxisLpHz, now, tau, immediate, 18000);
    this.setSmooth(g.paSatDryGain.gain, 1 - dsp.pa.warmthDrive, now, tau, immediate, 1);
    this.setSmooth(g.paSatWetGain.gain, dsp.pa.warmthDrive, now, tau, immediate, 0);

    // Stage 2: Pure Full-Band Phase-Coherent M/S Direct Stage + Dual-Wavefront Air + Natural Haas 3D Steering
    this.setSmooth(g.midDirectGain.gain, dsp.stage.midDirectGain, now, tau, immediate, 1);
    this.setSmooth(g.sideBassAnchorFilter.frequency, dsp.stage.sideBassAnchorHz, now, tau, immediate, 145);
    this.setSmooth(g.sideBassAnchorFilter.gain, dsp.stage.sideBassAnchorDb, now, tau, immediate, 0);
    this.setSmooth(g.sideGain.gain, dsp.stage.sideWidth, now, tau, immediate, 1);

    this.setSmooth(g.frontPinnaHp.frequency, dsp.stage.frontPinnaHpHz, now, tau, immediate, 1600);
    this.setSmooth(g.frontPinnaLp.frequency, dsp.stage.frontPinnaLpHz, now, tau, immediate, 4600);
    this.setSmooth(g.frontArrivalGain.gain, dsp.stage.frontArrivalGain, now, tau, immediate, 0);
    this.setSmooth(g.frontDelayL.delayTime, dsp.stage.frontArrivalLeftSec, now, 0.036, immediate, 0.0135);
    this.setSmooth(g.frontDelayR.delayTime, dsp.stage.frontArrivalRightSec, now, 0.036, immediate, 0.01382);

    this.setSmooth(g.directDelayL.delayTime, dsp.binaural.directDelayLeftSec, now, 0.036, immediate, 0.0005);
    this.setSmooth(g.directDelayR.delayTime, dsp.binaural.directDelayRightSec, now, 0.036, immediate, 0.0005);
    this.setSmooth(g.headShadowL.frequency, dsp.binaural.headShadowFreqHz, now, tau, immediate, 2400);
    this.setSmooth(g.headShadowR.frequency, dsp.binaural.headShadowFreqHz, now, tau, immediate, 2400);
    this.setSmooth(g.headShadowL.gain, dsp.binaural.headShadowLeftDb, now, tau, immediate, 0);
    this.setSmooth(g.headShadowR.gain, dsp.binaural.headShadowRightDb, now, tau, immediate, 0);
    this.setSmooth(g.headShadowLpL.frequency, dsp.binaural.headShadowLpLeftHz, now, tau, immediate, 20000);
    this.setSmooth(g.headShadowLpR.frequency, dsp.binaural.headShadowLpRightHz, now, tau, immediate, 20000);
    this.setSmooth(g.directIldGainL.gain, dsp.binaural.directIldGainLeft, now, tau, immediate, 1);
    this.setSmooth(g.directIldGainR.gain, dsp.binaural.directIldGainRight, now, tau, immediate, 1);

    // Dragonfly M/S Venue Send Matrix
    this.setSmooth(g.venueSendMidGain.gain, dsp.stage.venueSendMidGain, now, tau, immediate, 0);
    this.setSmooth(g.venueSendSideGain.gain, dsp.stage.venueSendSideGain, now, tau, immediate, 0);
    this.setSmooth(g.venueSendHp.frequency, dsp.stage.venueSendHpHz, now, tau, immediate, 195);
    this.setSmooth(g.venueSendLp.frequency, dsp.stage.venueSendLpHz, now, tau, immediate, 4500);

    // Stage 3: Real-Time 2D Ray-Traced Binaural Early Reflections + Opposite-Bowl Parallax
    const er = dsp.earlyReflections;
    this.setSmooth(g.erWallLp.frequency, er.wallAbsorptionLpHz, now, tau, immediate, 3600);
    this.setSmooth(g.erLeftDelay.delayTime, er.leftWallDelaySec, now, delayTau, immediate, 0.024);
    this.setSmooth(g.erRightDelay.delayTime, er.rightWallDelaySec, now, delayTau, immediate, 0.026);
    this.setSmooth(g.erRearDelayL.delayTime, er.rearWallDelayLeftSec, now, delayTau, immediate, 0.042);
    this.setSmooth(g.erRearDelayR.delayTime, er.rearWallDelayRightSec, now, delayTau, immediate, 0.045);
    this.setSmooth(g.erCanopyDelayL.delayTime, er.canopyDelaySec, now, delayTau, immediate, 0.036);
    this.setSmooth(g.erCanopyDelayR.delayTime, er.canopyDelaySec + 0.0017, now, delayTau, immediate, 0.0377);
    this.setSmooth(g.erLeftGainL.gain, er.leftWallGainL, now, tau, immediate, 0);
    this.setSmooth(g.erLeftGainR.gain, er.leftWallGainR, now, tau, immediate, 0);
    this.setSmooth(g.erRightGainL.gain, er.rightWallGainL, now, tau, immediate, 0);
    this.setSmooth(g.erRightGainR.gain, er.rightWallGainR, now, tau, immediate, 0);
    this.setSmooth(g.erRearGainL.gain, er.rearWallGainL, now, tau, immediate, 0);
    this.setSmooth(g.erRearGainR.gain, er.rearWallGainR, now, tau, immediate, 0);
    this.setSmooth(g.erCanopyGainL.gain, er.canopyGainL, now, tau, immediate, 0);
    this.setSmooth(g.erCanopyGainR.gain, er.canopyGainR, now, tau, immediate, 0);

    // Stage 4A: Contralateral Slapback + Multi-Tap SoFi Delay-Tower & Opposite-Bowl Echo Cluster
    this.setSmooth(g.slapDelayL.delayTime, dsp.slapback.delayLeftSec, now, delayTau, immediate, 0.092);
    this.setSmooth(g.slapDelayR.delayTime, dsp.slapback.delayRightSec, now, delayTau, immediate, 0.112);
    this.setSmooth(g.slapHpL.frequency, dsp.slapback.hpfHz, now, tau, immediate, 220);
    this.setSmooth(g.slapHpR.frequency, dsp.slapback.hpfHz, now, tau, immediate, 220);
    this.setSmooth(g.slapLpL.frequency, dsp.slapback.lpfHz, now, tau, immediate, 2900);
    this.setSmooth(g.slapLpR.frequency, dsp.slapback.lpfHz, now, tau, immediate, 2900);
    this.setSmooth(g.slapFbLtoR.gain, dsp.slapback.feedback, now, tau, immediate, 0);
    this.setSmooth(g.slapFbRtoL.gain, dsp.slapback.feedback, now, tau, immediate, 0);
    this.setSmooth(g.slapbackMixGainL.gain, dsp.slapback.mixGainLeft, now, tau, immediate, 0);
    this.setSmooth(g.slapbackMixGainR.gain, dsp.slapback.mixGainRight, now, tau, immediate, 0);

    const se = dsp.stadiumEcho;
    this.setSmooth(g.stEchoHp.frequency, se.hpfHz, now, tau, immediate, 240);
    this.setSmooth(g.stEchoLp.frequency, se.lpfHz, now, tau, immediate, 2300);
    const stFbLpHz =
      dsp.profile === 'classic'
        ? 1850
        : Math.round(Math.max(1850, Math.min(2450, se.lpfHz * 0.88)));
    this.setSmooth(g.stFbLpL.frequency, stFbLpHz, now, tau, immediate, 1850);
    this.setSmooth(g.stFbLpR.frequency, stFbLpHz, now, tau, immediate, 1850);
    this.setSmooth(g.stTap1DelayL.delayTime, se.tap1LeftSec, now, delayTau, immediate, 0.125);
    this.setSmooth(g.stTap1DelayR.delayTime, se.tap1RightSec, now, delayTau, immediate, 0.142);
    this.setSmooth(g.stTap2DelayL.delayTime, se.tap2LeftSec, now, delayTau, immediate, 0.178);
    this.setSmooth(g.stTap2DelayR.delayTime, se.tap2RightSec, now, delayTau, immediate, 0.198);
    this.setSmooth(g.stTap3DelayL.delayTime, se.tap3LeftSec, now, delayTau, immediate, 0.228);
    this.setSmooth(g.stTap3DelayR.delayTime, se.tap3RightSec, now, delayTau, immediate, 0.248);
    this.setSmooth(g.stFbLtoR.gain, se.feedback, now, tau, immediate, 0);
    this.setSmooth(g.stFbRtoL.gain, se.feedback, now, tau, immediate, 0);
    this.setSmooth(g.stEchoMixGainL.gain, se.mixGainLeft, now, tau, immediate, 0);
    this.setSmooth(g.stEchoMixGainR.gain, se.mixGainRight, now, tau, immediate, 0);

    // Stage 4B: Venue Convolver Reverb + Seat Propagation Pre-Delay + Open-Bowl Parallax
    this.setSmooth(g.reverbPreDelay.delayTime, dsp.reverb.extraPreDelaySec, now, delayTau, immediate, 0);
    this.setSmooth(g.reverbPostWarmth.frequency, dsp.reverb.postWarmthHz, now, tau, immediate, 3800);
    this.setSmooth(g.reverbPostWarmth.gain, dsp.reverb.postWarmthDb, now, tau, immediate, 0);
    this.setSmooth(g.reverbPanGainL.gain, dsp.reverb.wetPanGainLeft, now, tau, immediate, 1);
    this.setSmooth(g.reverbPanGainR.gain, dsp.reverb.wetPanGainRight, now, tau, immediate, 1);

    if (!dsp.active) {
      if (this.irSwapTimer !== null) {
        globalThis.clearTimeout(this.irSwapTimer);
        this.irSwapTimer = null;
      }
      this.irSwapSeq += 1;
      this.setSmooth(g.reverbWetGain.gain, 0, now, tau, immediate, 0);
    } else {
      const targetVenue = dsp.venue;
      const targetProfile = dsp.profile;
      const irKey = this.getIrCacheKey(targetVenue, targetProfile);
      const cachedIr = this.irCache.get(irKey);
      if (cachedIr) {
        this.swapConvolverBufferSmoothly(cachedIr, dsp.reverb.wetGain, immediate);
      } else {
        const seq = ++this.irSwapSeq;
        void this.ensureVenueIrAsync(targetVenue, targetProfile)
          .then((ir) => {
            if (this.disposed || seq !== this.irSwapSeq || !this.lastSettings) {
              return;
            }
            const liveDsp = computeConcertDspParams(
              this.lastSettings,
              this.lastMasterBypassed,
              this.lastTelemetry
            );
            if (
              !liveDsp.active ||
              liveDsp.venue !== targetVenue ||
              liveDsp.profile !== targetProfile
            ) {
              return;
            }
            this.swapConvolverBufferSmoothly(ir, liveDsp.reverb.wetGain, false);
          })
          .catch(() => {});
      }
    }

    // Reset real-time reverb/echo ducker cleanly to unity whenever ducking is disabled or bypassed
    if (!dsp.active || !dsp.reverbDucker.enabled || !musicPlaying) {
      this.reverbDuckerState = {
        fastEnergy: 0,
        phraseEnergy: 0,
        reverbGainMult: 1,
        echoGainMult: 1,
      };
      this.setSmooth(g.reverbDuckGain.gain, 1, now, tau, immediate, 1);
      this.setSmooth(g.echoDuckGainL.gain, 1, now, tau, immediate, 1);
      this.setSmooth(g.echoDuckGainR.gain, 1, now, tau, immediate, 1);
    }

    // Stage 5: Venue-Specific Crowd Spectral/Surround Spatializer + Playback Sync
    this.setSmooth(g.crowdHp.frequency, dsp.crowd.hpHz, now, tau, immediate, 150);
    const effectiveCrowdLpHz =
      dsp.active && musicPlaying && dsp.crowd.enabled
        ? Math.round(
            Math.max(850, Math.min(7800, dsp.crowd.lpHz * this.lastCrowdLpScale))
          )
        : dsp.crowd.lpHz;
    this.setSmooth(g.crowdLp.frequency, effectiveCrowdLpHz, now, tau, immediate, 4900);
    this.setSmooth(g.crowdSideGain.gain, dsp.crowd.stereoWidth, now, tau, immediate, 1);
    this.setSmooth(g.crowdPanGainL.gain, 1 - dsp.crowd.panBias, now, tau, immediate, 1);
    this.setSmooth(g.crowdPanGainR.gain, 1 + dsp.crowd.panBias, now, tau, immediate, 1);

    this.syncCrowdPlaybackInternal(dsp, musicPlaying, immediate);
    this.syncDynamicTimer(dsp, musicPlaying);
    return dsp;
  }

  public updateCrowdPlayback(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    immediate = false,
    explicitTelemetry?: ConcertSeatTelemetry | null
  ): void {
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;
    if (this.disposed) return;

    const dsp = computeConcertDspParams(
      settings,
      masterBypassed,
      explicitTelemetry
    );
    if (!dsp.active || !musicPlaying || !dsp.reverbDucker.enabled) {
      this.reverbDuckerState = {
        fastEnergy: 0,
        phraseEnergy: 0,
        reverbGainMult: 1,
        echoGainMult: 1,
      };
      const now = this.ctx.currentTime;
      this.setSmooth(this.nodes.reverbDuckGain.gain, 1, now, 0.04, immediate, 1);
      this.setSmooth(this.nodes.echoDuckGainL.gain, 1, now, 0.04, immediate, 1);
      this.setSmooth(this.nodes.echoDuckGainR.gain, 1, now, 0.04, immediate, 1);
    }
    this.syncCrowdPlaybackInternal(dsp, musicPlaying, immediate);
    this.syncDynamicTimer(dsp, musicPlaying);
  }

  /** 获取当前实时动态包络状态快照（供 `LiveConcertProcessor.getRealtimeTelemetry` 读取） */
  public getDynamicDiagnostics(): {
    crowdDynamicState: ConcertCrowdDynamicState;
    reverbDuckerState: ConcertReverbDuckerState;
    lastCrowdLpScale: number;
    lastReactiveResult: ConcertCrowdReactiveResult;
  } {
    return {
      crowdDynamicState: { ...this.crowdDynamicState },
      reverbDuckerState: { ...this.reverbDuckerState },
      lastCrowdLpScale: this.lastCrowdLpScale,
      lastReactiveResult: { ...this.lastReactiveResult },
    };
  }

  private stopDynamicTimer(): void {
    if (this.dynamicTimer !== null) {
      globalThis.clearInterval(this.dynamicTimer);
      this.dynamicTimer = null;
    }
  }

  private syncDynamicTimer(dsp: ConcertDspParams, musicPlaying: boolean): void {
    const needsRealtimeDriver =
      !this.disposed &&
      this.autoTimerIntervalMs > 0 &&
      dsp.active &&
      musicPlaying &&
      (dsp.reverbDucker.enabled || dsp.crowd.enabled);
    if (!needsRealtimeDriver) {
      this.stopDynamicTimer();
      return;
    }
    if (this.dynamicTimer !== null) return;
    const timer = globalThis.setInterval(() => {
      this.stepDynamicRealtimeFrame(false);
    }, this.autoTimerIntervalMs);
    (timer as unknown as { unref?: () => void })?.unref?.();
    this.dynamicTimer = timer;
  }

  private stopCrowdSourceImmediate(): void {
    if (this.crowdSource) {
      try {
        this.crowdSource.stop();
        this.crowdSource.disconnect();
      } catch {
        // ignore
      }
      this.crowdSource = null;
      this.crowdSourceVenue = null;
    }
  }

  private syncCrowdPlaybackInternal(
    dsp: ConcertDspParams,
    musicPlaying: boolean,
    immediate: boolean
  ): void {
    const g = this.nodes;
    const now = this.ctx.currentTime;
    const audible = dsp.active && musicPlaying && dsp.crowd.enabled;

    if (!audible) {
      if (this.crowdSwapTimer !== null) {
        globalThis.clearTimeout(this.crowdSwapTimer);
        this.crowdSwapTimer = null;
      }
      this.crowdSwapSeq += 1;
      try {
        const cur = g.crowdGain.gain.value;
        this.anchorParam(g.crowdGain.gain, now, cur);
        if (immediate) {
          g.crowdGain.gain.setValueAtTime(0, now);
        } else {
          g.crowdGain.gain.linearRampToValueAtTime(0, now + 0.12);
        }
      } catch {
        g.crowdGain.gain.value = 0;
      }

      if (this.crowdSource && this.crowdStopTimer === null) {
        this.crowdStopTimer = globalThis.setTimeout(() => {
          this.crowdStopTimer = null;
          if (this.disposed) return;
          const stillAudible = Boolean(
            this.lastSettings?.enabled &&
              !this.lastMasterBypassed &&
              this.lastMusicPlaying &&
              (this.lastSettings?.crowdLevel ?? 0) > 0.001
          );
          if (!stillAudible) {
            this.stopCrowdSourceImmediate();
          }
        }, 180);
      }
      this.lastReactiveResult = {
        gain: 0,
        surgeMultiplier: 1,
        energyNorm: 0,
        lpCutoffScale: 0.45,
      };
      return;
    }

    if (this.crowdStopTimer !== null) {
      globalThis.clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }

    const targetVenue = dsp.venue;
    const reactive = computeConcertCrowdReactiveGain({
      crowdLevel: dsp.crowd.level,
      venue: targetVenue,
      musicRms: 0,
      active: true,
      smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
      elevationGainScale: dsp.crowd.elevationGainScale,
      onsetBoost: this.crowdDynamicState.onsetBoost,
      profile: dsp.profile,
    });
    this.lastCrowdLpScale = reactive.lpCutoffScale;
    this.lastReactiveResult = reactive;

    const mountOrSwapCrowd = (buffer: AudioBuffer) => {
      if (this.disposed || !this.lastSettings) return;
      const liveDsp = computeConcertDspParams(
        this.lastSettings,
        this.lastMasterBypassed,
        this.lastTelemetry
      );
      if (
        !liveDsp.active ||
        !this.lastMusicPlaying ||
        !liveDsp.crowd.enabled ||
        liveDsp.venue !== targetVenue
      ) {
        return;
      }

      const startSourceAndFadeIn = () => {
        if (this.disposed || !this.lastSettings) return;
        const freshDsp = computeConcertDspParams(
          this.lastSettings,
          this.lastMasterBypassed,
          this.lastTelemetry
        );
        if (
          !freshDsp.active ||
          !this.lastMusicPlaying ||
          !freshDsp.crowd.enabled ||
          freshDsp.venue !== targetVenue
        ) {
          return;
        }
        this.stopCrowdSourceImmediate();
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(g.crowdInputBus);
        try {
          src.start(0);
          this.crowdSource = src;
          this.crowdSourceVenue = targetVenue;
        } catch {
          try {
            src.disconnect();
          } catch {
            // ignore
          }
          return;
        }
        const liveReactive = computeConcertCrowdReactiveGain({
          crowdLevel: freshDsp.crowd.level,
          venue: targetVenue,
          musicRms: 0,
          active: true,
          smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
          elevationGainScale: freshDsp.crowd.elevationGainScale,
          onsetBoost: this.crowdDynamicState.onsetBoost,
          profile: freshDsp.profile,
        });
        this.lastCrowdLpScale = liveReactive.lpCutoffScale;
        this.lastReactiveResult = liveReactive;
        const tNow = this.ctx.currentTime;
        this.setSmooth(
          g.crowdGain.gain,
          liveReactive.gain,
          tNow,
          immediate ? 0.025 : 0.11,
          immediate,
          g.crowdGain.gain.value
        );
        this.setSmooth(
          g.crowdLp.frequency,
          Math.round(
            Math.max(
              850,
              Math.min(7800, freshDsp.crowd.lpHz * liveReactive.lpCutoffScale)
            )
          ),
          tNow,
          immediate ? 0.025 : 0.095,
          immediate,
          g.crowdLp.frequency.value
        );
      };

      // Venue switch while crowd is already playing -> clickless 95ms fade-out then swap & fade-in
      if (this.crowdSource && this.crowdSourceVenue !== targetVenue) {
        if (this.crowdSwapTimer !== null) {
          globalThis.clearTimeout(this.crowdSwapTimer);
          this.crowdSwapTimer = null;
        }
        const seq = ++this.crowdSwapSeq;
        const tNow = this.ctx.currentTime;
        try {
          this.anchorParam(g.crowdGain.gain, tNow, g.crowdGain.gain.value);
          g.crowdGain.gain.linearRampToValueAtTime(0, tNow + 0.095);
        } catch {
          g.crowdGain.gain.value = 0;
        }
        this.crowdSwapTimer = globalThis.setTimeout(() => {
          this.crowdSwapTimer = null;
          if (seq !== this.crowdSwapSeq) return;
          startSourceAndFadeIn();
        }, 105);
        return;
      }

      if (!this.crowdSource) {
        startSourceAndFadeIn();
        return;
      }

      const liveReactive = computeConcertCrowdReactiveGain({
        crowdLevel: liveDsp.crowd.level,
        venue: targetVenue,
        musicRms: 0,
        active: true,
        smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
        elevationGainScale: liveDsp.crowd.elevationGainScale,
        onsetBoost: this.crowdDynamicState.onsetBoost,
        profile: liveDsp.profile,
      });
      this.lastCrowdLpScale = liveReactive.lpCutoffScale;
      this.lastReactiveResult = liveReactive;
      const tNow = this.ctx.currentTime;
      this.setSmooth(
        g.crowdGain.gain,
        liveReactive.gain,
        tNow,
        immediate ? 0.02 : 0.075,
        immediate,
        g.crowdGain.gain.value
      );
      this.setSmooth(
        g.crowdLp.frequency,
        Math.round(
          Math.max(
            850,
            Math.min(7800, liveDsp.crowd.lpHz * liveReactive.lpCutoffScale)
          )
        ),
        tNow,
        immediate ? 0.02 : 0.095,
        immediate,
        g.crowdLp.frequency.value
      );
    };

    const cached = this.crowdBufferCache.get(targetVenue);
    if (cached) {
      mountOrSwapCrowd(cached);
    } else {
      const seq = ++this.crowdSwapSeq;
      void this.ensureVenueCrowdBufferAsync(targetVenue)
        .then((buf) => {
          if (seq !== this.crowdSwapSeq) return;
          mountOrSwapCrowd(buf);
        })
        .catch(() => {});
    }

    if (this.crowdSource && this.crowdSourceVenue === targetVenue) {
      this.setSmooth(
        g.crowdGain.gain,
        reactive.gain,
        now,
        immediate ? 0.02 : 0.075,
        immediate,
        g.crowdGain.gain.value
      );
      this.setSmooth(
        g.crowdLp.frequency,
        Math.round(
          Math.max(850, Math.min(7800, dsp.crowd.lpHz * reactive.lpCutoffScale))
        ),
        now,
        immediate ? 0.02 : 0.095,
        immediate,
        g.crowdLp.frequency.value
      );
    }
  }

  /**
   * 读取前级纯干声能量并同步推进：
   * 1) Stage 4B/4A `imax-film` 瞬态差分人声清透混响/回声闪避器；
   * 2) Stage 5 安静前奏压低 <-> 副歌爆发沸腾人声声浪动态引擎（增益 + 动态低通）。
   */
  public stepDynamicRealtimeFrame(
    forceStep: boolean,
    explicitDtSec?: number
  ): ConcertCrowdReactiveResult {
    if (this.disposed || !this.lastSettings) {
      return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
    }
    const settings = this.lastSettings;
    if (!settings.enabled || this.lastMasterBypassed || !this.lastMusicPlaying) {
      return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
    }

    const nowMs = nowPerfMs();
    let dtSec = 0.025;
    if (typeof explicitDtSec === 'number' && Number.isFinite(explicitDtSec)) {
      dtSec = Math.max(0.01, Math.min(1.0, explicitDtSec));
    } else if (this.lastDynamicTickMs > 0) {
      const elapsedSec = (nowMs - this.lastDynamicTickMs) / 1000;
      if (!forceStep && elapsedSec < 0.012) {
        return { ...this.lastReactiveResult };
      }
      dtSec =
        forceStep && elapsedSec < 0.012
          ? 0.04
          : Math.max(0.012, Math.min(0.45, elapsedSec));
    } else {
      dtSec = forceStep ? 0.04 : 0.025;
    }
    this.lastDynamicTickMs = nowMs;

    const g = this.nodes;
    let dryRms = 0;
    if (g.dryEnergyAnalyser) {
      try {
        g.dryEnergyAnalyser.getFloatTimeDomainData(this.dryEnergyBuffer);
        let sumSq = 0;
        const len = this.dryEnergyBuffer.length;
        for (let i = 0; i < len; i++) {
          const s = this.dryEnergyBuffer[i];
          sumSq += s * s;
        }
        dryRms = Math.sqrt(sumSq / Math.max(1, len));
      } catch {
        dryRms = 0;
      }
    }
    if ((!Number.isFinite(dryRms) || dryRms <= 1e-6) && g.energyAnalyser) {
      try {
        g.energyAnalyser.getFloatTimeDomainData(this.energyBuffer);
        let postSq = 0;
        for (let i = 0; i < this.energyBuffer.length; i++) {
          const s = this.energyBuffer[i];
          postSq += s * s;
        }
        dryRms = Math.sqrt(postSq / Math.max(1, this.energyBuffer.length));
      } catch {
        dryRms = 0;
      }
    }

    const targetEnergy = computeConcertMusicEnergyNorm(dryRms);
    const dsp = computeConcertDspParams(
      settings,
      this.lastMasterBypassed,
      this.lastTelemetry
    );
    const now = this.ctx.currentTime;

    // A. Real-Time Transient-Differential Reverb/Echo Ducker ('imax-film')
    if (dsp.reverbDucker.enabled) {
      const prevMult = this.reverbDuckerState.reverbGainMult;
      this.reverbDuckerState = stepConcertReverbDucker(
        this.reverbDuckerState,
        targetEnergy,
        dsp.reverbDucker,
        dtSec
      );
      const duckTau =
        this.reverbDuckerState.reverbGainMult < prevMult ? 0.018 : 0.042;
      this.setSmooth(
        g.reverbDuckGain.gain,
        this.reverbDuckerState.reverbGainMult,
        now,
        duckTau,
        false,
        g.reverbDuckGain.gain.value
      );
      this.setSmooth(
        g.echoDuckGainL.gain,
        this.reverbDuckerState.echoGainMult,
        now,
        duckTau,
        false,
        g.echoDuckGainL.gain.value
      );
      this.setSmooth(
        g.echoDuckGainR.gain,
        this.reverbDuckerState.echoGainMult,
        now,
        duckTau,
        false,
        g.echoDuckGainR.gain.value
      );
    }

    // B. Hushed-Intro <-> Chorus-Eruption Human Crowd Dynamic Engine
    if (!dsp.crowd.enabled) {
      this.lastReactiveResult = {
        gain: 0,
        surgeMultiplier: 1,
        energyNorm: 0,
        lpCutoffScale: 0.45,
      };
      return { ...this.lastReactiveResult };
    }

    this.crowdDynamicState = stepConcertCrowdDynamicState(
      this.crowdDynamicState,
      targetEnergy,
      dtSec
    );

    const reactive = computeConcertCrowdReactiveGain({
      crowdLevel: dsp.crowd.level,
      venue: dsp.venue,
      musicRms: dryRms,
      active: true,
      smoothedEnergyNorm: this.crowdDynamicState.smoothedEnergy,
      elevationGainScale: dsp.crowd.elevationGainScale,
      onsetBoost: this.crowdDynamicState.onsetBoost,
      profile: dsp.profile,
    });
    this.lastCrowdLpScale = reactive.lpCutoffScale;
    this.lastReactiveResult = reactive;

    if (!this.crowdSource || this.crowdSourceVenue !== dsp.venue) {
      this.syncCrowdPlaybackInternal(dsp, this.lastMusicPlaying, false);
      return { ...reactive };
    }

    this.setSmooth(
      g.crowdGain.gain,
      reactive.gain,
      now,
      0.075,
      false,
      g.crowdGain.gain.value
    );
    this.setSmooth(
      g.crowdLp.frequency,
      Math.round(
        Math.max(850, Math.min(7800, dsp.crowd.lpHz * reactive.lpCutoffScale))
      ),
      now,
      0.095,
      false,
      g.crowdLp.frequency.value
    );
    return { ...reactive };
  }

  /**
   * 实时动态包络推进入口（兼容宿主管线 ~8Hz 轮询驱动，与内部 25ms 驱动无缝协同）。
   */
  public updateCrowdReactiveEnvelope(
    settings: ConcertModeSettings,
    masterBypassed: boolean,
    musicPlaying: boolean,
    explicitTelemetry?: ConcertSeatTelemetry | null,
    explicitDtSec?: number
  ): ConcertCrowdReactiveResult {
    if (this.disposed) {
      return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
    }
    this.lastSettings = settings;
    this.lastMasterBypassed = masterBypassed;
    this.lastMusicPlaying = musicPlaying;
    this.lastTelemetry = explicitTelemetry ?? null;

    if (!settings.enabled || masterBypassed || !musicPlaying) {
      this.stopDynamicTimer();
      return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
    }

    return this.stepDynamicRealtimeFrame(true, explicitDtSec);
  }

  public dispose(): void {
    this.disposed = true;
    this.stopDynamicTimer();
    if (this.irSwapTimer !== null) {
      globalThis.clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }
    this.irSwapSeq += 1;
    this.irCache.clear();
    this.irPending.clear();

    if (this.crowdStopTimer !== null) {
      globalThis.clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }
    if (this.crowdSwapTimer !== null) {
      globalThis.clearTimeout(this.crowdSwapTimer);
      this.crowdSwapTimer = null;
    }
    this.crowdSwapSeq += 1;
    this.stopCrowdSourceImmediate();
    this.crowdBufferCache.clear();
    this.crowdBufferPending.clear();
    this.lastDynamicTickMs = 0;

    for (const node of this.nodes.allNodes) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 2. LiveConcertProcessor — 即插即用高层 Web Audio 实时演唱会声场处理器
// ---------------------------------------------------------------------------

/**
 * 独立即插即用 Web Audio 七级演唱会现场声场处理器（100% 向下兼容 v1 API）。
 *
 * 3 行代码即可接入任意播放器或 Web Audio 音频链：
 * ```ts
 * const ctx = new AudioContext();
 * const concert = new LiveConcertProcessor(ctx, {
 *   enabled: true,
 *   venue: 'stadium',
 *   profile: 'imax-film',
 * });
 * concert.connectMediaElement(audioEl).connect(ctx.destination);
 * ```
 */
export class LiveConcertProcessor {
  /** 绑定的 Web Audio 上下文 */
  public readonly context: AudioContext;
  /** 标准输入端口节点（可将任意上游 AudioNode 连接至此） */
  public readonly input: GainNode;
  /** 标准输出端口节点（可连接至 `ctx.destination` 或下游效果器） */
  public readonly output: GainNode;
  /** 出口实时频谱/波形分析器（fftSize = 512，供 UI 绘制 60fps 频谱与电平表） */
  public readonly analyser: AnalyserNode;

  private readonly inputEnergyAnalyser: AnalyserNode;
  private readonly subgraph: ConcertWebAudioSubgraph;
  private readonly inputTimeDomainBuffer: Float32Array<ArrayBuffer>;
  private readonly outputTimeDomainBuffer: Float32Array<ArrayBuffer>;

  private settings: ConcertModeSettings;
  private bypassed: boolean;
  private playing: boolean;
  private disposed = false;

  private connectedMediaCleanup: (() => void) | null = null;
  private readonly connectedSources = new Set<AudioNode>();

  constructor(
    context: AudioContext,
    initialSettings?: Partial<ConcertModeSettings>,
    options: LiveConcertProcessorOptions = {}
  ) {
    this.context = context;
    this.settings = normalizeConcertSettings(initialSettings);
    this.bypassed = Boolean(options.initialBypassed);
    this.playing = Boolean(options.initialPlaying);

    const pollMs =
      typeof options.reactivePollIntervalMs === 'number' &&
      Number.isFinite(options.reactivePollIntervalMs)
        ? Math.max(0, options.reactivePollIntervalMs)
        : 25;
    const enableSafetyLimiter = options.enableSafetyLimiter !== false;

    this.input = context.createGain();
    this.input.gain.value = 1;

    // 前级纯干声零反馈能量分析器（作为 createdAnalysers[0] 创建并复用于子图侧链）
    this.inputEnergyAnalyser = context.createAnalyser();
    this.inputEnergyAnalyser.fftSize = 256;
    this.inputEnergyAnalyser.smoothingTimeConstant = 0.55;
    this.input.connect(this.inputEnergyAnalyser);

    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.78;

    this.output = context.createGain();
    this.output.gain.value = 1;
    this.analyser.connect(this.output);

    this.subgraph = new ConcertWebAudioSubgraph(
      context,
      this.inputEnergyAnalyser,
      this.analyser,
      this.analyser,
      defaultAnchorParam,
      {
        enableSafetyLimiter,
        routeCrowdThroughLimiter: enableSafetyLimiter,
        autoTimerIntervalMs: pollMs,
        externalDryAnalyser: this.inputEnergyAnalyser,
      }
    );

    this.inputTimeDomainBuffer = new Float32Array(
      new ArrayBuffer(this.inputEnergyAnalyser.fftSize * 4)
    );
    this.outputTimeDomainBuffer = new Float32Array(
      new ArrayBuffer(this.analyser.fftSize * 4)
    );

    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      true
    );
  }

  /**
   * 快捷接入任意 HTML `<audio>` / `<video>` 元素（自动复用同上下文的 MediaElementAudioSourceNode），
   * 并默认监听 `play` / `pause` / `ended` 事件自动同步万人声浪与混响闪避启停。
   */
  public connectMediaElement(
    audioEl: HTMLMediaElement,
    options: ConnectMediaElementOptions = {}
  ): this {
    this.assertNotDisposed();
    this.cleanupMediaElementBinding();

    let ctxMap = mediaElementSourceCache.get(this.context);
    if (!ctxMap) {
      ctxMap = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
      mediaElementSourceCache.set(this.context, ctxMap);
    }

    let sourceNode = ctxMap.get(audioEl);
    if (!sourceNode) {
      sourceNode = this.context.createMediaElementSource(audioEl);
      ctxMap.set(audioEl, sourceNode);
    }

    sourceNode.connect(this.input);
    this.connectedSources.add(sourceNode);

    const autoSync = options.autoSyncPlayingState !== false;
    if (autoSync) {
      const onPlay = () => this.setPlayingState(true);
      const onPauseOrEnd = () => this.setPlayingState(false);
      audioEl.addEventListener('play', onPlay);
      audioEl.addEventListener('pause', onPauseOrEnd);
      audioEl.addEventListener('ended', onPauseOrEnd);
      this.setPlayingState(!audioEl.paused && !audioEl.ended);

      this.connectedMediaCleanup = () => {
        audioEl.removeEventListener('play', onPlay);
        audioEl.removeEventListener('pause', onPauseOrEnd);
        audioEl.removeEventListener('ended', onPauseOrEnd);
        try {
          sourceNode?.disconnect(this.input);
        } catch {
          // ignore
        }
        if (sourceNode) this.connectedSources.delete(sourceNode);
      };
    } else {
      this.connectedMediaCleanup = () => {
        try {
          sourceNode?.disconnect(this.input);
        } catch {
          // ignore
        }
        if (sourceNode) this.connectedSources.delete(sourceNode);
      };
    }

    return this;
  }

  /** 快捷接入任意上游 Web Audio `AudioNode`（返回处理器自身，便于链式 `.connect(ctx.destination)`） */
  public connectSourceNode(node: AudioNode): this {
    this.assertNotDisposed();
    node.connect(this.input);
    this.connectedSources.add(node);
    return this;
  }

  /** `connectSourceNode` 便捷别名 */
  public connectSource(node: AudioNode): this {
    return this.connectSourceNode(node);
  }

  /** 将演唱会处理器输出连接至下游节点（如 `ctx.destination`） */
  public connect(
    destination: AudioNode,
    outputIndex?: number,
    inputIndex?: number
  ): AudioNode {
    this.assertNotDisposed();
    return this.output.connect(destination, outputIndex, inputIndex);
  }

  /** 断开演唱会处理器输出端连接 */
  public disconnect(): void {
    try {
      this.output.disconnect();
    } catch {
      // ignore
    }
  }

  /** 局部更新任意一项或多项声学参数（含 2D 选座坐标与三档风格）并平滑过渡生效 */
  public updateSettings(
    partial: Partial<ConcertModeSettings>,
    options: {
      immediate?: boolean;
      telemetry?: ConcertSeatTelemetry | null;
    } = {}
  ): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    const next = normalizeConcertSettings({ ...this.settings, ...partial });
    this.settings = next;
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      Boolean(options.immediate),
      undefined,
      options.telemetry ?? null
    );
    return this.getSettings();
  }

  /** 切换演唱会场馆（支持 18ms 微淡出无咔哒声切换物理脉冲 IR 与 95ms 无缝切换场馆声浪） */
  public setVenue(
    venue: ConcertVenueId,
    autoEnable = true
  ): ConcertModeSettings {
    if (this.disposed || !isConcertVenueId(venue)) return this.getSettings();
    const nextEnabled = autoEnable ? true : this.settings.enabled;
    this.settings = normalizeConcertSettings({
      ...this.settings,
      venue,
      enabled: nextEnabled,
    });
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      false
    );
    return this.getSettings();
  }

  /** 切换三档现场听感风格（`'classic' | 'imax-film' | 'fancam-live'`），自动平滑热切换风格定制 IR */
  public setProfile(profile: ConcertAcousticProfile): ConcertModeSettings {
    if (this.disposed || !isConcertAcousticProfile(profile)) {
      return this.getSettings();
    }
    this.settings = normalizeConcertSettings({
      ...this.settings,
      profile,
    });
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      false
    );
    return this.getSettings();
  }

  /** 设置 2D 场馆选座坐标（自动边界钳位、规避舞台盲区并同步全部 7 级声学参数） */
  public setSeatPosition(
    seatX: number,
    seatY: number,
    options: { immediate?: boolean } = {}
  ): ConcertSeatTelemetry {
    const clamped = clampSeatToVenue(this.settings.venue, { seatX, seatY });
    const telemetry = resolveConcertSeatTelemetry(this.settings.venue, clamped);
    if (!this.disposed) {
      this.settings = normalizeConcertSettings({
        ...this.settings,
        seatX: telemetry.seatX,
        seatY: telemetry.seatY,
        seatDistance: telemetry.seatDistance,
      });
      this.subgraph.applySettings(
        this.settings,
        this.bypassed,
        this.playing,
        Boolean(options.immediate),
        undefined,
        telemetry
      );
    }
    return telemetry;
  }

  /** 开关演唱会现场声场（false 时切换至并行 100% 零相位染色纯导线直通） */
  public setEnabled(enabled: boolean): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    this.settings = { ...this.settings, enabled: Boolean(enabled) };
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      false
    );
    return this.getSettings();
  }

  /**
   * A/B 原声盲听即时旁路开关：
   * `true` 时不破坏任何用户设置，瞬时切至并行纯导线 100% 零相位染色直通并 120ms 内静默淡出声浪；
   * `false` 时平滑恢复七级演唱会物理声场。
   */
  public setBypassed(bypassed: boolean): boolean {
    if (this.disposed) return this.bypassed;
    const next = Boolean(bypassed);
    if (this.bypassed === next) return this.bypassed;
    this.bypassed = next;
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      false,
      0.018
    );
    return this.bypassed;
  }

  /** `setBypassed` 便捷别名 */
  public setBypass(bypassed: boolean): boolean {
    return this.setBypassed(bypassed);
  }

  /** 查询当前是否处于 A/B 原声盲听旁路状态 */
  public isBypassed(): boolean {
    return this.bypassed;
  }

  /** 通知引擎当前播放器是否处于播放状态（暂停时自动静默淡出声浪并复位闪避器） */
  public setPlayingState(playing: boolean): void {
    if (this.disposed) return;
    const next = Boolean(playing);
    if (this.playing === next) return;
    this.playing = next;
    this.subgraph.updateCrowdPlayback(
      this.settings,
      this.bypassed,
      this.playing,
      false
    );
  }

  /** `setPlayingState` 便捷别名 */
  public setPlaying(playing: boolean): void {
    this.setPlayingState(playing);
  }

  /** 查询引擎当前记录的播放状态 */
  public isPlaying(): boolean {
    return this.playing;
  }

  /** 恢复所有声学推子至默认推荐值（保持当前开关状态不变） */
  public resetSettings(): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    this.settings = normalizeConcertSettings({
      ...CONCERT_MODE_DEFAULTS,
      enabled: this.settings.enabled,
    });
    this.subgraph.applySettings(
      this.settings,
      this.bypassed,
      this.playing,
      false
    );
    return this.getSettings();
  }

  /** 获取当前配置副本 */
  public getSettings(): ConcertModeSettings {
    return { ...this.settings };
  }

  /** 获取当前 2D 场馆选座实时物理几何遥测 */
  public getSeatTelemetry(): ConcertSeatTelemetry {
    const hasCoord =
      typeof this.settings.seatX === 'number' &&
      typeof this.settings.seatY === 'number';
    return resolveConcertSeatTelemetry(
      this.settings.venue,
      hasCoord
        ? { seatX: this.settings.seatX, seatY: this.settings.seatY }
        : null,
      this.settings.seatDistance
    );
  }

  /** 获取当前求解出的完整七级物理声学参数快照 */
  public getAcousticParams(): ConcertDspParams {
    return computeConcertDspParams(this.settings, this.bypassed);
  }

  /** 提前在后台时间分片异步预热指定场馆+风格的物理脉冲响应（IR）与 14s 4 层人声声浪缓冲 */
  public async prewarmVenue(
    venue: ConcertVenueId = this.settings.venue,
    profile: ConcertAcousticProfile = this.settings.profile ?? 'classic'
  ): Promise<void> {
    if (this.disposed || !isConcertVenueId(venue)) return;
    await this.subgraph.prewarmVenue(venue, profile);
  }

  /**
   * 手动推进一步音乐前级 RMS 追踪（同时驱动 `imax-film` 实时瞬态差分混响闪避与第 5 级人声声浪沸腾）。
   */
  public updateCrowdEnvelope(dtSec?: number): ConcertCrowdReactiveResult {
    if (this.disposed) {
      return { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };
    }
    return this.subgraph.updateCrowdReactiveEnvelope(
      this.settings,
      this.bypassed,
      this.playing,
      null,
      dtSec
    );
  }

  /** 获取实时音频与七级物理声学遥测快照 */
  public getRealtimeTelemetry(): ConcertRealtimeTelemetry {
    const seatTelemetry = this.getSeatTelemetry();
    const params = computeConcertDspParams(
      this.settings,
      this.bypassed,
      seatTelemetry
    );
    const inputRms = this.disposed
      ? 0
      : this.measureAnalyserRms(
          this.inputEnergyAnalyser,
          this.inputTimeDomainBuffer
        );
    const outputRms = this.disposed
      ? 0
      : this.measureAnalyserRms(this.analyser, this.outputTimeDomainBuffer);

    const diag = this.subgraph.getDynamicDiagnostics();
    const crowdAudible =
      !this.disposed && params.active && this.playing && params.crowd.enabled;
    const crowdState = crowdAudible
      ? computeConcertCrowdReactiveGain({
          crowdLevel: params.crowd.level,
          venue: params.venue,
          musicRms: inputRms,
          active: true,
          smoothedEnergyNorm: diag.crowdDynamicState.smoothedEnergy,
          elevationGainScale: params.crowd.elevationGainScale,
          onsetBoost: diag.crowdDynamicState.onsetBoost,
          profile: params.profile,
        })
      : { gain: 0, surgeMultiplier: 1, energyNorm: 0, lpCutoffScale: 0.45 };

    return {
      inputRms,
      inputDbfs: rmsToDbfs(inputRms),
      outputRms,
      outputDbfs: rmsToDbfs(outputRms),
      crowdEnergyNorm: crowdState.energyNorm,
      crowdSurgeMultiplier: crowdState.surgeMultiplier,
      crowdGain: crowdState.gain,
      crowdLpCutoffScale: crowdState.lpCutoffScale,
      crowdOnsetBoost: crowdAudible ? diag.crowdDynamicState.onsetBoost : 0,
      reverbDuckerGainMult:
        params.active && params.reverbDucker.enabled && this.playing
          ? diag.reverbDuckerState.reverbGainMult
          : 1,
      echoDuckerGainMult:
        params.active && params.reverbDucker.enabled && this.playing
          ? diag.reverbDuckerState.echoGainMult
          : 1,
      seatTelemetry,
      active: params.active,
      bypassed: this.bypassed,
      playing: this.playing,
      params,
    };
  }

  /** `getRealtimeTelemetry` 便捷别名 */
  public getTelemetry(): ConcertRealtimeTelemetry {
    return this.getRealtimeTelemetry();
  }

  /** 彻底销毁处理器：停止所有定时器与声浪循环、解绑媒体事件、断开全部 Web Audio 节点并释放缓存 */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.cleanupMediaElementBinding();
    for (const src of this.connectedSources) {
      try {
        src.disconnect(this.input);
      } catch {
        // ignore
      }
    }
    this.connectedSources.clear();

    this.subgraph.dispose();
    for (const node of [
      this.input,
      this.inputEnergyAnalyser,
      this.analyser,
      this.output,
    ]) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('LiveConcertProcessor 已被 dispose() 销毁，无法继续操作。');
    }
  }

  private cleanupMediaElementBinding(): void {
    if (this.connectedMediaCleanup) {
      this.connectedMediaCleanup();
      this.connectedMediaCleanup = null;
    }
  }

  private measureAnalyserRms(
    analyser: AnalyserNode | null,
    buffer: Float32Array<ArrayBuffer>
  ): number {
    if (!analyser) return 0;
    try {
      analyser.getFloatTimeDomainData(buffer);
    } catch {
      return 0;
    }
    let sumSq = 0;
    for (let i = 0; i < buffer.length; i++) {
      const s = buffer[i];
      sumSq += s * s;
    }
    return Math.sqrt(sumSq / Math.max(1, buffer.length));
  }
}

// ---------------------------------------------------------------------------
// 3. 离线预计算自动化曲线 + OfflineAudioContext 七级全通扩散极速渲染器
// ---------------------------------------------------------------------------

/**
 * 基于干声 PCM 数据预计算离线渲染所需的「音乐前级短时 RMS -> 万人声浪沸腾（增益 + 动态亮度）」时间轴关键帧。
 * 与实时图使用完全一致的 `stepConcertCrowdDynamicState` + `computeConcertCrowdReactiveGain` 引擎。
 */
export function computeOfflineCrowdAutomationCurve(
  channels: readonly Float32Array[],
  sampleRate: number,
  settings: Partial<ConcertModeSettings>,
  totalDurationSec: number,
  hopSec = 0.1,
  explicitTelemetry?: ConcertSeatTelemetry | null
): OfflineCrowdAutomationPoint[] {
  const dsp = computeConcertDspParams(settings, false, explicitTelemetry);
  if (!dsp.active || !dsp.crowd.enabled || channels.length === 0) {
    return [
      {
        timeSec: 0,
        gain: 0,
        energyNorm: 0,
        surgeMultiplier: 1,
        lpCutoffScale: 0.45,
        lpHz: Math.round(Math.max(850, Math.min(7800, dsp.crowd.lpHz * 0.45))),
      },
    ];
  }

  const sr = Math.max(8000, sampleRate);
  const hop = Math.max(0.025, Math.min(0.5, hopSec));
  const hopSamples = Math.max(64, Math.floor(sr * hop));
  const sourceSamples = channels[0].length;
  const sourceDurationSec = sourceSamples / sr;
  const safeTotalSec = Math.max(sourceDurationSec, totalDurationSec);
  const chCount = Math.min(2, channels.length);

  const points: OfflineCrowdAutomationPoint[] = [];
  let dynState: ConcertCrowdDynamicState = {
    smoothedEnergy: 0.14,
    baselineEnergy: 0.16,
    onsetBoost: 0,
  };

  for (let offset = 0; offset < sourceSamples; offset += hopSamples) {
    const end = Math.min(sourceSamples, offset + hopSamples);
    const frameCount = Math.max(1, end - offset);
    let sumSq = 0;
    for (let ch = 0; ch < chCount; ch++) {
      const data = channels[ch];
      for (let i = offset; i < end; i++) {
        const s = data[i];
        sumSq += s * s;
      }
    }
    const rms = Math.sqrt(sumSq / (frameCount * chCount));
    const targetEnergy = computeConcertMusicEnergyNorm(rms);
    dynState = stepConcertCrowdDynamicState(
      dynState,
      targetEnergy,
      frameCount / sr
    );
    const reactive = computeConcertCrowdReactiveGain({
      crowdLevel: dsp.crowd.level,
      venue: dsp.venue,
      musicRms: rms,
      active: true,
      smoothedEnergyNorm: dynState.smoothedEnergy,
      elevationGainScale: dsp.crowd.elevationGainScale,
      onsetBoost: dynState.onsetBoost,
      profile: dsp.profile,
    });
    const lpHz = Math.round(
      Math.max(850, Math.min(7800, dsp.crowd.lpHz * reactive.lpCutoffScale))
    );
    points.push({
      timeSec: offset / sr,
      gain: reactive.gain,
      energyNorm: reactive.energyNorm,
      surgeMultiplier: reactive.surgeMultiplier,
      lpCutoffScale: reactive.lpCutoffScale,
      lpHz,
    });
  }

  // 在结尾场馆余韵阶段优雅淡出万人声浪至 0
  const tailAvailable = Math.max(0, safeTotalSec - sourceDurationSec);
  const fadeOutSec = Math.min(1.35, Math.max(0.18, tailAvailable * 0.6));
  const fadeEndTime = Math.min(safeTotalSec, sourceDurationSec + fadeOutSec);
  const dimLpHz = Math.round(
    Math.max(850, Math.min(7800, dsp.crowd.lpHz * 0.42))
  );

  if (points.length === 0) {
    points.push({
      timeSec: 0,
      gain: 0,
      energyNorm: 0,
      surgeMultiplier: 1,
      lpCutoffScale: 0.42,
      lpHz: dimLpHz,
    });
  } else {
    points.push({
      timeSec: fadeEndTime,
      gain: 0,
      energyNorm: 0,
      surgeMultiplier: 1,
      lpCutoffScale: 0.42,
      lpHz: dimLpHz,
    });
    if (safeTotalSec > fadeEndTime + 0.01) {
      points.push({
        timeSec: safeTotalSec,
        gain: 0,
        energyNorm: 0,
        surgeMultiplier: 1,
        lpCutoffScale: 0.42,
        lpHz: dimLpHz,
      });
    }
  }

  return points;
}

/**
 * 基于干声 PCM 数据预计算 `imax-film` 离线瞬态差分混响/回声闪避包络自动化曲线（默认 25ms 帧步长）。
 * 与实时图严格共享 `stepConcertReverbDucker` 双包络差分求解器，
 * 在乐句末尾与歌曲尾奏余韵段自动绽放星空混响并优雅回落至 1.0。
 */
export function computeOfflineReverbDuckerAutomationCurve(
  channels: readonly Float32Array[],
  sampleRate: number,
  settings: Partial<ConcertModeSettings>,
  totalDurationSec: number,
  hopSec = 0.025,
  explicitTelemetry?: ConcertSeatTelemetry | null
): OfflineReverbDuckerAutomationPoint[] {
  const dsp = computeConcertDspParams(settings, false, explicitTelemetry);
  if (!dsp.active || !dsp.reverbDucker.enabled || channels.length === 0) {
    return [
      {
        timeSec: 0,
        reverbGainMult: 1,
        echoGainMult: 1,
        fastEnergy: 0,
        phraseEnergy: 0,
      },
    ];
  }

  const sr = Math.max(8000, sampleRate);
  const hop = Math.max(0.012, Math.min(0.1, hopSec));
  const hopSamples = Math.max(64, Math.floor(sr * hop));
  const sourceSamples = channels[0].length;
  const sourceDurationSec = sourceSamples / sr;
  const safeTotalSec = Math.max(sourceDurationSec, totalDurationSec);
  const chCount = Math.min(2, channels.length);

  const points: OfflineReverbDuckerAutomationPoint[] = [];
  let state: ConcertReverbDuckerState = {
    fastEnergy: 0,
    phraseEnergy: 0,
    reverbGainMult: 1,
    echoGainMult: 1,
  };

  for (let offset = 0; offset < sourceSamples; offset += hopSamples) {
    const end = Math.min(sourceSamples, offset + hopSamples);
    const frameCount = Math.max(1, end - offset);
    let sumSq = 0;
    for (let ch = 0; ch < chCount; ch++) {
      const data = channels[ch];
      for (let i = offset; i < end; i++) {
        const s = data[i];
        sumSq += s * s;
      }
    }
    const rms = Math.sqrt(sumSq / (frameCount * chCount));
    const energy = computeConcertMusicEnergyNorm(rms);
    state = stepConcertReverbDucker(
      state,
      energy,
      dsp.reverbDucker,
      frameCount / sr
    );
    points.push({
      timeSec: offset / sr,
      reverbGainMult: state.reverbGainMult,
      echoGainMult: state.echoGainMult,
      fastEnergy: state.fastEnergy,
      phraseEnergy: state.phraseEnergy,
    });
  }

  // 在音乐正文结束后的余韵段以静音输入继续推进闪避器，让最后一句人声尾音自然绽放
  for (let t = sourceDurationSec; t <= safeTotalSec + 1e-6; t += hop) {
    const clampedT = Math.min(safeTotalSec, t);
    state = stepConcertReverbDucker(state, 0, dsp.reverbDucker, hop);
    points.push({
      timeSec: clampedT,
      reverbGainMult: state.reverbGainMult,
      echoGainMult: state.echoGainMult,
      fastEnergy: state.fastEnergy,
      phraseEnergy: state.phraseEnergy,
    });
    if (clampedT >= safeTotalSec) break;
  }

  return points;
}

/**
 * 基于浏览器原生 `OfflineAudioContext` 将任意干声 `AudioBuffer` 极速离线渲染为
 * 与实时图 100% 同源的完整七级全通扩散演唱会现场版 `AudioBuffer`（供导出 16/24/32-bit WAV）。
 */
export async function renderConcertOffline(
  sourceBuffer: AudioBuffer,
  settings?: Partial<ConcertModeSettings>,
  options: RenderConcertOfflineOptions = {}
): Promise<AudioBuffer> {
  if (!sourceBuffer || sourceBuffer.length <= 0) {
    throw new Error('renderConcertOffline 需要传入有效的非空 AudioBuffer。');
  }

  const OfflineCtor =
    (
      globalThis as unknown as {
        OfflineAudioContext?: typeof OfflineAudioContext;
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).OfflineAudioContext ||
    (
      globalThis as unknown as {
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;

  if (!OfflineCtor) {
    throw new Error(
      '当前运行环境不支持 OfflineAudioContext，请在现代浏览器或 Electron 渲染进程中调用 renderConcertOffline。'
    );
  }

  const reportProgress = (p: number) => {
    if (typeof options.onProgress === 'function') {
      options.onProgress(Math.max(0, Math.min(1, p)));
    }
  };

  reportProgress(0.05);

  const effectiveEnabled =
    options.forceEnable === true
      ? true
      : typeof settings?.enabled === 'boolean'
        ? settings.enabled
        : true;
  const resolvedSettings = normalizeConcertSettings({
    ...settings,
    enabled: effectiveEnabled,
  });
  const dsp = computeConcertDspParams(
    resolvedSettings,
    false,
    options.explicitTelemetry ?? null
  );

  const sampleRate = sourceBuffer.sampleRate;
  const sourceDurationSec = sourceBuffer.length / sampleRate;
  const tailDurationSec = dsp.active
    ? Math.max(
        0,
        options.tailDurationSec ??
          Math.min(
            5.0,
            dsp.reverb.durationSec * 0.85 + dsp.reverb.totalPreDelaySec + 0.35
          )
      )
    : 0;
  const totalDurationSec = sourceDurationSec + tailDurationSec;
  const totalFrames = Math.max(
    sourceBuffer.length,
    Math.ceil(totalDurationSec * sampleRate)
  );

  const offlineCtx = new OfflineCtor(2, totalFrames, sampleRate);
  const inputNode = offlineCtx.createGain();
  inputNode.gain.value = 1;
  const outputNode = offlineCtx.createGain();
  outputNode.gain.value = 1;
  outputNode.connect(offlineCtx.destination);

  const enableSafetyLimiter = options.enableSafetyLimiter !== false;
  const graph = buildConcert7StageNodes(
    offlineCtx,
    inputNode,
    outputNode,
    outputNode,
    {
      enableSafetyLimiter,
      routeCrowdThroughLimiter: enableSafetyLimiter,
      enableAnalysers: false,
    }
  );

  // 挂载干声源
  const musicSource = offlineCtx.createBufferSource();
  musicSource.buffer = sourceBuffer;
  musicSource.connect(inputNode);

  // 写入与实时图 100% 一致的全部七级声学参数
  applyConcertDspParamsStaticAtZero(graph, dsp);

  if (dsp.active) {
    const rawChannels: Float32Array[] = [];
    for (let ch = 0; ch < Math.min(2, sourceBuffer.numberOfChannels); ch++) {
      rawChannels.push(sourceBuffer.getChannelData(ch));
    }

    // 1. 合成三档风格专属场馆物理脉冲响应（IR）并严格保持 normalize = false
    const ir = await synthesizeConcertVenueImpulseAsync(dsp.venue, sampleRate, {
      profile: dsp.profile,
      sliceBudgetMs: 4,
      allowYield: true,
    });
    const irBuffer = offlineCtx.createBuffer(2, ir.left.length, ir.sampleRate);
    irBuffer.getChannelData(0).set(ir.left);
    irBuffer.getChannelData(1).set(ir.right);
    graph.convolver.normalize = false;
    graph.convolver.buffer = irBuffer;
    reportProgress(0.32);

    // 2. 若启用 `imax-film` 实时混响闪避器，预计算并写入 25ms 精度双包络瞬态差分闪避自动化
    if (dsp.reverbDucker.enabled) {
      const duckerCurve = computeOfflineReverbDuckerAutomationCurve(
        rawChannels,
        sampleRate,
        resolvedSettings,
        totalDurationSec,
        0.025,
        options.explicitTelemetry ?? null
      );
      const first = duckerCurve[0];
      graph.reverbDuckGain.gain.setValueAtTime(first?.reverbGainMult ?? 1, 0);
      graph.echoDuckGainL.gain.setValueAtTime(first?.echoGainMult ?? 1, 0);
      graph.echoDuckGainR.gain.setValueAtTime(first?.echoGainMult ?? 1, 0);
      for (let i = 1; i < duckerCurve.length; i++) {
        const pt = duckerCurve[i];
        graph.reverbDuckGain.gain.linearRampToValueAtTime(
          pt.reverbGainMult,
          pt.timeSec
        );
        graph.echoDuckGainL.gain.linearRampToValueAtTime(
          pt.echoGainMult,
          pt.timeSec
        );
        graph.echoDuckGainR.gain.linearRampToValueAtTime(
          pt.echoGainMult,
          pt.timeSec
        );
      }
    }

    // 3. 若开启第 5 级万人人声声浪，合成场馆专属 4 层声带谐波声浪并写入沸腾增益 + 动态低通自动化
    if (dsp.crowd.enabled) {
      const crowd = await synthesizeConcertCrowdSamplesAsync(sampleRate, {
        venue: dsp.venue,
        sliceBudgetMs: 4,
        allowYield: true,
      });
      let crowdAudioBuf: AudioBuffer;
      try {
        crowdAudioBuf = offlineCtx.createBuffer(
          2,
          crowd.left.length,
          crowd.sampleRate
        );
        crowdAudioBuf.getChannelData(0).set(crowd.left);
        crowdAudioBuf.getChannelData(1).set(crowd.right);
      } catch {
        crowdAudioBuf = offlineCtx.createBuffer(
          2,
          crowd.left.length,
          sampleRate
        );
        crowdAudioBuf.getChannelData(0).set(crowd.left);
        crowdAudioBuf.getChannelData(1).set(crowd.right);
      }

      const curve = computeOfflineCrowdAutomationCurve(
        rawChannels,
        sampleRate,
        resolvedSettings,
        totalDurationSec,
        0.1,
        options.explicitTelemetry ?? null
      );

      graph.crowdGain.gain.setValueAtTime(curve[0]?.gain ?? 0, 0);
      graph.crowdLp.frequency.setValueAtTime(
        curve[0]?.lpHz ?? dsp.crowd.lpHz,
        0
      );
      for (let i = 1; i < curve.length; i++) {
        graph.crowdGain.gain.linearRampToValueAtTime(
          curve[i].gain,
          curve[i].timeSec
        );
        graph.crowdLp.frequency.linearRampToValueAtTime(
          curve[i].lpHz,
          curve[i].timeSec
        );
      }

      const crowdSource = offlineCtx.createBufferSource();
      crowdSource.buffer = crowdAudioBuf;
      crowdSource.loop = true;
      crowdSource.connect(graph.crowdInputBus);
      crowdSource.start(0);
      crowdSource.stop(totalDurationSec);
    }
    reportProgress(0.58);

    // 4. 尾部混响自然余韵渐弱淡出，确保 WAV 结尾丝滑归零无爆音
    const fadeOutSec = Math.min(
      tailDurationSec * 0.85,
      Math.max(0, options.tailFadeOutSec ?? 0.45)
    );
    if (fadeOutSec > 0.02) {
      const fadeStart = Math.max(
        sourceDurationSec,
        totalDurationSec - fadeOutSec
      );
      outputNode.gain.setValueAtTime(1, fadeStart);
      outputNode.gain.linearRampToValueAtTime(0, totalDurationSec);
    }
  } else {
    reportProgress(0.58);
  }

  musicSource.start(0);
  reportProgress(0.7);

  const rendered = await offlineCtx.startRendering();
  reportProgress(1);
  return rendered;
}
