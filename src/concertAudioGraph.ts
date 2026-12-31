/**
 * 演唱会现场声场引擎 —— 独立即插即用 Web Audio 处理器与离线渲染器
 *
 * 包含两大核心能力：
 * 1. `LiveConcertProcessor`：传入任意 `AudioContext` 即可 3 行代码接入 `<audio>` / `<video>` / 任意 Web Audio 节点图，
 *    内部完整构建五级演唱会物理声学子图与并行 100% 零相位染色纯导线 A/B 盲听旁路，
 *    提供平滑无咔哒声调参（`setTargetAtTime`）、18ms 微淡出无爆音切换场馆脉冲（IR）、
 *    音乐前级零反馈 RMS 万人声浪沸腾跟随与实时 UI 遥测快照；
 * 2. `renderConcertOffline`：基于浏览器原生 `OfflineAudioContext` 构建完全同源的五级物理声学图
 *    （含预计算前级短时 RMS 自动化万人声浪包络与尾部自然混响余韵渐弱淡出），
 *    数秒内将整首干声 `AudioBuffer` 离线渲染为演唱会现场版 `AudioBuffer`。
 */

import {
  CONCERT_MODE_DEFAULTS,
  computeConcertMusicEnergyNorm,
  computeReactiveCrowdGain,
  isConcertVenueId,
  normalizeConcertSettings,
  solveConcertAcousticParams,
  stepConcertCrowdEnvelope,
  synthesizeConcertVenueImpulseAsync,
  synthesizeStadiumCrowdSamplesAsync,
  type ConcertCrowdReactiveResult,
  type ConcertDspParams,
  type ConcertModeSettings,
  type ConcertVenueId,
} from './concertEngine.ts';

/** `LiveConcertProcessor` 初始化可选配置 */
export interface LiveConcertProcessorOptions {
  /** 是否在激活支路末尾挂载透明安全软限幅器防止过载爆音（默认 true） */
  enableSafetyLimiter?: boolean;
  /** 初始是否处于 A/B 原声盲听旁路状态（默认 false） */
  initialBypassed?: boolean;
  /** 初始播放状态（仅影响第五级万人现场声浪是否随音乐自动启停，默认 false） */
  initialPlaying?: boolean;
  /** 音乐前级 RMS 追踪驱动万人声浪的自动轮询间隔（毫秒，默认 125ms 即 8Hz；设为 0 则改为手动调用 `updateCrowdEnvelope()`） */
  reactivePollIntervalMs?: number;
}

/** `connectMediaElement` 可选配置 */
export interface ConnectMediaElementOptions {
  /** 是否自动监听媒体元素的 `play` / `pause` / `ended` 事件并同步第五级万人声浪启停（默认 true） */
  autoSyncPlayingState?: boolean;
}

/** `LiveConcertProcessor.getRealtimeTelemetry()` 返回的实时遥测快照 */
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
  /** 当前万人声浪副歌沸腾激励倍率（0.78× ~ 1.54×） */
  crowdSurgeMultiplier: number;
  /** 当前万人声浪实际目标线性增益 */
  crowdGain: number;
  /** 五级演唱会声学链路当前是否激活 */
  active: boolean;
  /** 当前是否处于 A/B 原声盲听旁路状态 */
  bypassed: boolean;
  /** 当前是否处于播放态 */
  playing: boolean;
  /** 当前生效的完整五级物理声学参数快照 */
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
  /** 是否启用安全软限幅器防削波（默认 true） */
  enableSafetyLimiter?: boolean;
  /**
   * 当 `settings.enabled` 未显式指定时默认按 `true` 渲染演唱会效果；
   * 若希望无论 `settings.enabled` 为何值都强制按开启状态渲染，可设为 `true`
   */
  forceEnable?: boolean;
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
}

/** 内部统一五级 Web Audio 声学子图句柄（实时处理器与离线渲染器完全共用同一拓扑） */
interface ConcertAudioSubgraph {
  input: GainNode;
  output: GainNode;
  inputEnergyAnalyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  bypassGain: GainNode;
  activeInGain: GainNode;
  wetOutGain: GainNode;
  headroomGain: GainNode;
  subWallFilter: BiquadFilterNode;
  mudCutFilter: BiquadFilterNode;
  hornPresenceFilter: BiquadFilterNode;
  airAbsorptionFilter: BiquadFilterNode;
  midDirectGain: GainNode;
  sideBassAnchor: BiquadFilterNode;
  sideGain: GainNode;
  frontArrivalGain: GainNode;
  venueSendMidGain: GainNode;
  venueSendSideGain: GainNode;
  slapDelayL: DelayNode;
  slapDelayR: DelayNode;
  slapFbLtoR: GainNode;
  slapFbRtoL: GainNode;
  slapbackMixGain: GainNode;
  reverbPreDelay: DelayNode;
  convolver: ConvolverNode;
  reverbWetGain: GainNode;
  crowdGain: GainNode;
  safetyLimiter: DynamicsCompressorNode | null;
  allNodes: AudioNode[];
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
 * 在任意 `BaseAudioContext`（`AudioContext` 或 `OfflineAudioContext`）中构建
 * 完全一致的五级演唱会物理声学信号链 + 并行零相位染色纯导线直通支路。
 */
function buildConcertAudioSubgraph(
  ctx: BaseAudioContext,
  options: { enableSafetyLimiter: boolean; enableAnalysers: boolean }
): ConcertAudioSubgraph {
  const allNodes: AudioNode[] = [];
  const track = <T extends AudioNode>(node: T): T => {
    allNodes.push(node);
    return node;
  };

  // 标准入口与出口端口
  const input = track(ctx.createGain());
  input.gain.value = 1;

  // 前级位透明零反馈能量分析器（位于声浪混音之前，避免声浪自我反馈循环）
  let inputEnergyAnalyser: AnalyserNode | null = null;
  let branchEntry: AudioNode = input;
  if (options.enableAnalysers) {
    inputEnergyAnalyser = track(ctx.createAnalyser());
    inputEnergyAnalyser.fftSize = 256;
    inputEnergyAnalyser.smoothingTimeConstant = 0.65;
    input.connect(inputEnergyAnalyser);
    branchEntry = inputEnergyAnalyser;
  }

  // 并行纯导线零相位染色直通支路（关闭或 A/B 盲听旁路时 bypassGain = 1、activeInGain = 0、wetOutGain = 0）
  const bypassGain = track(ctx.createGain());
  bypassGain.gain.value = 1;
  const activeInGain = track(ctx.createGain());
  activeInGain.gain.value = 0;
  const wetOutGain = track(ctx.createGain());
  wetOutGain.gain.value = 0;
  const outputSum = track(ctx.createGain());
  outputSum.gain.value = 1;
  const activeBus = track(ctx.createGain());
  activeBus.gain.value = 1;

  branchEntry.connect(bypassGain);
  bypassGain.connect(outputSum);

  // ---------------- 第一级：大型线阵主扩 PA 与双 18 寸超低音音墙 ----------------
  const headroomGain = track(ctx.createGain());
  headroomGain.gain.value = 1;

  const subsonicHp = track(ctx.createBiquadFilter());
  subsonicHp.type = 'highpass';
  subsonicHp.frequency.value = 40;
  subsonicHp.Q.value = 0.707;

  const subWallFilter = track(ctx.createBiquadFilter());
  subWallFilter.type = 'peaking';
  subWallFilter.frequency.value = 66;
  subWallFilter.Q.value = 0.88;
  subWallFilter.gain.value = 0;

  const mudCutFilter = track(ctx.createBiquadFilter());
  mudCutFilter.type = 'peaking';
  mudCutFilter.frequency.value = 265;
  mudCutFilter.Q.value = 1.15;
  mudCutFilter.gain.value = 0;

  const hornPresenceFilter = track(ctx.createBiquadFilter());
  hornPresenceFilter.type = 'peaking';
  hornPresenceFilter.frequency.value = 3150;
  hornPresenceFilter.Q.value = 0.95;
  hornPresenceFilter.gain.value = 0;

  const airAbsorptionFilter = track(ctx.createBiquadFilter());
  airAbsorptionFilter.type = 'highshelf';
  airAbsorptionFilter.frequency.value = 9000;
  airAbsorptionFilter.gain.value = 0;

  branchEntry.connect(activeInGain);
  activeInGain.connect(headroomGain);
  headroomGain.connect(subsonicHp);
  subsonicHp.connect(subWallFilter);
  subWallFilter.connect(mudCutFilter);
  mudCutFilter.connect(hornPresenceFilter);
  hornPresenceFilter.connect(airAbsorptionFilter);

  // ---------------- 第二级：M/S 脱箱前置舞台投射 + 145Hz 低频锁中 + 差异化场馆发送 ----------------
  const msSplitter = track(ctx.createChannelSplitter(2));
  const stageMerger = track(ctx.createChannelMerger(2));

  // M = 0.5 * L + 0.5 * R
  const midInL = track(ctx.createGain());
  const midInR = track(ctx.createGain());
  midInL.gain.value = 0.5;
  midInR.gain.value = 0.5;
  const midBus = track(ctx.createGain());
  midBus.gain.value = 1;

  // S = 0.5 * L - 0.5 * R
  const sideInL = track(ctx.createGain());
  const sideInR = track(ctx.createGain());
  sideInL.gain.value = 0.5;
  sideInR.gain.value = -0.5;
  const sideBus = track(ctx.createGain());
  sideBus.gain.value = 1;

  const midDirectGain = track(ctx.createGain());
  midDirectGain.gain.value = 1;

  // 侧声道 145Hz 低频锁中低架滤波器（展宽舞台时依然锁紧低音中心）
  const sideBassAnchor = track(ctx.createBiquadFilter());
  sideBassAnchor.type = 'lowshelf';
  sideBassAnchor.frequency.value = 145;
  sideBassAnchor.gain.value = 0;
  const sideGain = track(ctx.createGain());
  sideGain.gain.value = 1;
  const sideToL = track(ctx.createGain());
  const sideToR = track(ctx.createGain());
  sideToL.gain.value = 1;
  sideToR.gain.value = -1;

  // 前置舞台耳廓双耳早到达簇（13.5ms L / 13.82ms R + 1.6k~4.6kHz 耳廓共振带通）
  const pinnaHp = track(ctx.createBiquadFilter());
  pinnaHp.type = 'highpass';
  pinnaHp.frequency.value = 1600;
  pinnaHp.Q.value = 0.707;
  const pinnaLp = track(ctx.createBiquadFilter());
  pinnaLp.type = 'lowpass';
  pinnaLp.frequency.value = 4600;
  pinnaLp.Q.value = 0.707;
  const frontArrivalGain = track(ctx.createGain());
  frontArrivalGain.gain.value = 0;
  const frontDelayL = track(ctx.createDelay(0.05));
  const frontDelayR = track(ctx.createDelay(0.05));
  frontDelayL.delayTime.value = 0.0135;
  frontDelayR.delayTime.value = 0.01382;

  airAbsorptionFilter.connect(msSplitter);
  msSplitter.connect(midInL, 0);
  msSplitter.connect(midInR, 1);
  midInL.connect(midBus);
  midInR.connect(midBus);

  msSplitter.connect(sideInL, 0);
  msSplitter.connect(sideInR, 1);
  sideInL.connect(sideBus);
  sideInR.connect(sideBus);

  // 中置直达声 + 耳廓双耳前置早到达 -> 舞台混音合路器
  midBus.connect(midDirectGain);
  midDirectGain.connect(stageMerger, 0, 0);
  midDirectGain.connect(stageMerger, 0, 1);

  midBus.connect(pinnaHp);
  pinnaHp.connect(pinnaLp);
  pinnaLp.connect(frontArrivalGain);
  frontArrivalGain.connect(frontDelayL);
  frontArrivalGain.connect(frontDelayR);
  frontDelayL.connect(stageMerger, 0, 0);
  frontDelayR.connect(stageMerger, 0, 1);

  // 展宽侧声道（带 145Hz 低频锁中）-> 舞台混音合路器
  sideBus.connect(sideBassAnchor);
  sideBassAnchor.connect(sideGain);
  sideGain.connect(sideToL);
  sideGain.connect(sideToR);
  sideToL.connect(stageMerger, 0, 0);
  sideToR.connect(stageMerger, 0, 1);

  stageMerger.connect(activeBus);

  // 差异化 M/S 场馆发送矩阵（0.56 × Mid + 1.22 × Side -> 200Hz HPF -> 4600Hz LPF）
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
  venueSendHp.frequency.value = 200;
  venueSendHp.Q.value = 0.707;
  const venueSendLp = track(ctx.createBiquadFilter());
  venueSendLp.type = 'lowpass';
  venueSendLp.frequency.value = 4600;
  venueSendLp.Q.value = 0.707;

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

  // ---------------- 第三级 A：343 m/s 立体声看台交叉回声网络（210~2950Hz） ----------------
  const slapSplitter = track(ctx.createChannelSplitter(2));
  const slapMerger = track(ctx.createChannelMerger(2));
  const slapDelayL = track(ctx.createDelay(0.35));
  const slapDelayR = track(ctx.createDelay(0.35));
  slapDelayL.delayTime.value = 0.096;
  slapDelayR.delayTime.value = 0.114;

  const slapHpL = track(ctx.createBiquadFilter());
  slapHpL.type = 'highpass';
  slapHpL.frequency.value = 210;
  slapHpL.Q.value = 0.707;
  const slapLpL = track(ctx.createBiquadFilter());
  slapLpL.type = 'lowpass';
  slapLpL.frequency.value = 2950;
  slapLpL.Q.value = 0.707;

  const slapHpR = track(ctx.createBiquadFilter());
  slapHpR.type = 'highpass';
  slapHpR.frequency.value = 210;
  slapHpR.Q.value = 0.707;
  const slapLpR = track(ctx.createBiquadFilter());
  slapLpR.type = 'lowpass';
  slapLpR.frequency.value = 2950;
  slapLpR.Q.value = 0.707;

  const slapFbLtoR = track(ctx.createGain());
  const slapFbRtoL = track(ctx.createGain());
  slapFbLtoR.gain.value = 0;
  slapFbRtoL.gain.value = 0;
  const slapbackMixGain = track(ctx.createGain());
  slapbackMixGain.gain.value = 0;

  venueSendLp.connect(slapSplitter);

  // 左声道弹射对面右侧看台返回右耳，并向右侧延时器交叉反馈
  slapSplitter.connect(slapDelayL, 0);
  slapDelayL.connect(slapHpL);
  slapHpL.connect(slapLpL);
  slapLpL.connect(slapMerger, 0, 1);
  slapLpL.connect(slapFbLtoR);
  slapFbLtoR.connect(slapDelayR);

  // 右声道弹射对面左侧看台返回左耳，并向左侧延时器交叉反馈
  slapSplitter.connect(slapDelayR, 1);
  slapDelayR.connect(slapHpR);
  slapHpR.connect(slapLpR);
  slapLpR.connect(slapMerger, 0, 0);
  slapLpR.connect(slapFbRtoL);
  slapFbRtoL.connect(slapDelayL);

  slapMerger.connect(slapbackMixGain);
  slapbackMixGain.connect(activeBus);

  // ---------------- 第三级 B & 第四级：物理场馆脉冲卷积（normalize = false）+ 席位预延迟 ----------------
  const reverbPreDelay = track(ctx.createDelay(0.1));
  reverbPreDelay.delayTime.value = 0;
  const convolver = track(ctx.createConvolver());
  convolver.normalize = false;
  const reverbWetGain = track(ctx.createGain());
  reverbWetGain.gain.value = 0;

  venueSendLp.connect(reverbPreDelay);
  reverbPreDelay.connect(convolver);
  convolver.connect(reverbWetGain);
  reverbWetGain.connect(activeBus);

  // ---------------- 第五级：万人现场声浪混音 + 激活支路安全软限幅器防爆音 ----------------
  const crowdGain = track(ctx.createGain());
  crowdGain.gain.value = 0;

  const preLimiterMix = track(ctx.createGain());
  preLimiterMix.gain.value = 1;
  activeBus.connect(preLimiterMix);
  crowdGain.connect(preLimiterMix);

  let safetyLimiter: DynamicsCompressorNode | null = null;
  if (options.enableSafetyLimiter) {
    safetyLimiter = track(ctx.createDynamicsCompressor());
    safetyLimiter.threshold.value = -1.5;
    safetyLimiter.knee.value = 8;
    safetyLimiter.ratio.value = 10;
    safetyLimiter.attack.value = 0.003;
    safetyLimiter.release.value = 0.14;
    preLimiterMix.connect(safetyLimiter);
    safetyLimiter.connect(wetOutGain);
  } else {
    preLimiterMix.connect(wetOutGain);
  }
  wetOutGain.connect(outputSum);

  // 出口频谱与输出电平分析器（位透明，不引入任何染色）
  const output = track(ctx.createGain());
  output.gain.value = 1;

  let outputAnalyser: AnalyserNode | null = null;
  if (options.enableAnalysers) {
    outputAnalyser = track(ctx.createAnalyser());
    outputAnalyser.fftSize = 512;
    outputAnalyser.smoothingTimeConstant = 0.78;
    outputSum.connect(outputAnalyser);
    outputAnalyser.connect(output);
  } else {
    outputSum.connect(output);
  }

  return {
    input,
    output,
    inputEnergyAnalyser,
    outputAnalyser,
    bypassGain,
    activeInGain,
    wetOutGain,
    headroomGain,
    subWallFilter,
    mudCutFilter,
    hornPresenceFilter,
    airAbsorptionFilter,
    midDirectGain,
    sideBassAnchor,
    sideGain,
    frontArrivalGain,
    venueSendMidGain,
    venueSendSideGain,
    slapDelayL,
    slapDelayR,
    slapFbLtoR,
    slapFbRtoL,
    slapbackMixGain,
    reverbPreDelay,
    convolver,
    reverbWetGain,
    crowdGain,
    safetyLimiter,
    allNodes,
  };
}

/** 将静态或平滑值精确写入 AudioParam，自动截断残留曲线避免拉链噪声 */
function anchorAudioParam(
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
      // 回退至标准 cancelScheduledValues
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

/**
 * 独立即插即用 Web Audio 演唱会现场声场处理器。
 *
 * 3 行代码即可接入任意播放器或 Web Audio 音频链：
 * ```ts
 * const ctx = new AudioContext();
 * const concert = new LiveConcertProcessor(ctx, { enabled: true, venue: 'arena' });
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

  private readonly graph: ConcertAudioSubgraph;
  private readonly inputTimeDomainBuffer: Float32Array<ArrayBuffer>;
  private readonly outputTimeDomainBuffer: Float32Array<ArrayBuffer>;
  private readonly reactivePollIntervalMs: number;

  private settings: ConcertModeSettings;
  private bypassed: boolean;
  private playing: boolean;
  private disposed = false;

  // 场馆脉冲响应缓存与 18ms 无爆音微淡出切换状态
  private readonly irCache = new Map<ConcertVenueId, AudioBuffer>();
  private readonly irPending = new Map<ConcertVenueId, Promise<AudioBuffer>>();
  private irSwapTimer: number | null = null;
  private irSwapSeq = 0;

  // 第五级 14s 万人现场声浪状态
  private crowdBuffer: AudioBuffer | null = null;
  private crowdBufferPromise: Promise<AudioBuffer> | null = null;
  private crowdSource: AudioBufferSourceNode | null = null;
  private crowdStopTimer: number | null = null;
  private reactivePollTimer: number | null = null;
  private crowdSmoothedEnergy = 0.28;
  private crowdLastPollMs = 0;
  private lastReactiveResult: ConcertCrowdReactiveResult = {
    gain: 0,
    surgeMultiplier: 1,
    energyNorm: 0,
  };

  // 已接入的媒体元素事件解绑器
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
    this.reactivePollIntervalMs =
      typeof options.reactivePollIntervalMs === 'number' &&
      Number.isFinite(options.reactivePollIntervalMs)
        ? Math.max(0, options.reactivePollIntervalMs)
        : 125;

    this.graph = buildConcertAudioSubgraph(context, {
      enableSafetyLimiter: options.enableSafetyLimiter !== false,
      enableAnalysers: true,
    });

    this.input = this.graph.input;
    this.output = this.graph.output;
    this.analyser = this.graph.outputAnalyser as AnalyserNode;

    const inputFft = this.graph.inputEnergyAnalyser?.fftSize ?? 256;
    this.inputTimeDomainBuffer = new Float32Array(
      new ArrayBuffer(inputFft * 4)
    );
    this.outputTimeDomainBuffer = new Float32Array(
      new ArrayBuffer(this.analyser.fftSize * 4)
    );

    this.applyParamsSmoothly(true);
  }

  /**
   * 快捷接入任意 HTML `<audio>` / `<video>` 元素（自动复用同上下文的 MediaElementAudioSourceNode），
   * 并默认监听 `play` / `pause` / `ended` 事件自动同步万人声浪启停。
   * 返回处理器自身，便于直接链式 `.connect(ctx.destination)`。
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
          // 忽略已断开节点的异常
        }
        if (sourceNode) this.connectedSources.delete(sourceNode);
      };
    } else {
      this.connectedMediaCleanup = () => {
        try {
          sourceNode?.disconnect(this.input);
        } catch {
          // 忽略
        }
        if (sourceNode) this.connectedSources.delete(sourceNode);
      };
    }

    return this;
  }

  /**
   * 快捷接入任意上游 Web Audio `AudioNode`（如 `AudioBufferSourceNode`、`GainNode`、均衡器输出节点）。
   * 返回处理器自身，便于链式 `.connect(ctx.destination)`。
   */
  public connectSourceNode(node: AudioNode): this {
    this.assertNotDisposed();
    node.connect(this.input);
    this.connectedSources.add(node);
    return this;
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
      // 忽略
    }
  }

  /** 局部更新任意一项或多项声学参数并平滑过渡生效 */
  public updateSettings(
    partial: Partial<ConcertModeSettings>,
    options: { immediate?: boolean } = {}
  ): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    const next = normalizeConcertSettings({ ...this.settings, ...partial });
    this.settings = next;
    this.applyParamsSmoothly(Boolean(options.immediate));
    return this.getSettings();
  }

  /**
   * 切换演唱会场馆（支持 18ms 微淡出无咔哒声切换物理脉冲响应 IR）。
   * @param venue 目标场馆（`'livehouse' | 'arena' | 'stadium'`）
   * @param autoEnable 切换场馆时是否顺带开启演唱会模式（默认 true）
   */
  public setVenue(
    venue: ConcertVenueId,
    autoEnable = true
  ): ConcertModeSettings {
    if (this.disposed || !isConcertVenueId(venue)) return this.getSettings();
    const nextEnabled = autoEnable ? true : this.settings.enabled;
    this.settings = {
      ...this.settings,
      venue,
      enabled: nextEnabled,
    };
    this.applyParamsSmoothly(false);
    return this.getSettings();
  }

  /** 开关演唱会现场声场（false 时切换至并行 100% 零相位染色纯导线直通） */
  public setEnabled(enabled: boolean): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    this.settings = { ...this.settings, enabled: Boolean(enabled) };
    this.applyParamsSmoothly(false);
    return this.getSettings();
  }

  /**
   * A/B 原声盲听即时旁路开关：
   * `true` 时不破坏任何用户设置，瞬时切至并行纯导线 100% 零相位染色直通并 120ms 内静默淡出声浪；
   * `false` 时平滑恢复五级演唱会物理声场。
   */
  public setBypassed(bypassed: boolean): boolean {
    if (this.disposed) return this.bypassed;
    const next = Boolean(bypassed);
    if (this.bypassed === next) return this.bypassed;
    this.bypassed = next;
    this.applyParamsSmoothly(false, 0.018);
    return this.bypassed;
  }

  /** 查询当前是否处于 A/B 原声盲听旁路状态 */
  public isBypassed(): boolean {
    return this.bypassed;
  }

  /** 通知引擎当前播放器是否处于播放状态（暂停时自动平滑静默淡出万人声浪并在 180ms 后停止声浪节点释放算力） */
  public setPlayingState(playing: boolean): void {
    if (this.disposed) return;
    const next = Boolean(playing);
    if (this.playing === next) return;
    this.playing = next;
    this.syncCrowdPlayback(false);
    this.syncReactivePollTimer();
  }

  /** 查询引擎当前记录的播放状态 */
  public isPlaying(): boolean {
    return this.playing;
  }

  /** 恢复所有声学推子至「万人体育馆 · 内场黄金位」推荐值（保持当前开关状态不变） */
  public resetSettings(): ConcertModeSettings {
    if (this.disposed) return this.getSettings();
    this.settings = {
      ...CONCERT_MODE_DEFAULTS,
      enabled: this.settings.enabled,
    };
    this.applyParamsSmoothly(false);
    return this.getSettings();
  }

  /** 获取当前配置副本 */
  public getSettings(): ConcertModeSettings {
    return { ...this.settings };
  }

  /** 获取当前求解出的五级物理声学参数快照 */
  public getAcousticParams(): ConcertDspParams {
    return solveConcertAcousticParams(this.settings, this.bypassed);
  }

  /**
   * 提前在后台时间分片异步预热指定场馆脉冲响应（IR）与 14s 万人声浪缓冲，
   * 使首次开启或切换场馆时可零等待瞬时生效。
   */
  public async prewarmVenue(
    venue: ConcertVenueId = this.settings.venue
  ): Promise<void> {
    if (this.disposed || !isConcertVenueId(venue)) return;
    await Promise.all([
      this.ensureVenueIrAsync(venue),
      this.ensureCrowdBufferAsync(),
    ]);
  }

  /**
   * 读取前级输入短时 RMS 并推进一步万人声浪沸腾包络。
   * 默认在播放且声浪激活时由内置定时器以 8Hz 自动调用；亦可由外部 `requestAnimationFrame` 手动驱动。
   */
  public updateCrowdEnvelope(dtSec?: number): ConcertCrowdReactiveResult {
    if (this.disposed || !this.isCrowdAudible()) {
      this.lastReactiveResult = { gain: 0, surgeMultiplier: 1, energyNorm: 0 };
      return { ...this.lastReactiveResult };
    }

    const nowMs = nowPerfMs();
    const dt =
      typeof dtSec === 'number' && Number.isFinite(dtSec)
        ? Math.max(0.01, Math.min(1.0, dtSec))
        : this.crowdLastPollMs > 0
          ? Math.max(0.03, Math.min(0.5, (nowMs - this.crowdLastPollMs) / 1000))
          : 0.125;
    this.crowdLastPollMs = nowMs;

    const inputRms = this.measureAnalyserRms(
      this.graph.inputEnergyAnalyser,
      this.inputTimeDomainBuffer
    );
    const targetEnergy = computeConcertMusicEnergyNorm(inputRms);
    this.crowdSmoothedEnergy = stepConcertCrowdEnvelope(
      this.crowdSmoothedEnergy,
      targetEnergy,
      dt
    );

    if (!this.crowdSource) {
      this.syncCrowdPlayback(false);
    }

    const reactive = computeReactiveCrowdGain({
      crowdLevel: this.settings.crowdLevel,
      venue: this.settings.venue,
      musicRms: inputRms,
      active: true,
      smoothedEnergyNorm: this.crowdSmoothedEnergy,
    });
    this.lastReactiveResult = reactive;

    const now = this.context.currentTime;
    try {
      anchorAudioParam(
        this.graph.crowdGain.gain,
        now,
        this.graph.crowdGain.gain.value
      );
      this.graph.crowdGain.gain.setTargetAtTime(reactive.gain, now, 0.085);
    } catch {
      this.graph.crowdGain.gain.value = reactive.gain;
    }

    return { ...reactive };
  }

  /**
   * 获取实时音频与物理声学遥测快照（输入/输出 dBFS、副歌能量激励倍率、当前生效的五级物理参数），
   * 专为可视化仪表盘、频谱画布与席位声波路径图设计。
   */
  public getRealtimeTelemetry(): ConcertRealtimeTelemetry {
    const params = this.getAcousticParams();
    const inputRms = this.disposed
      ? 0
      : this.measureAnalyserRms(
          this.graph.inputEnergyAnalyser,
          this.inputTimeDomainBuffer
        );
    const outputRms = this.disposed
      ? 0
      : this.measureAnalyserRms(this.analyser, this.outputTimeDomainBuffer);

    const crowdAudible = !this.disposed && this.isCrowdAudible();
    const crowdState = crowdAudible
      ? computeReactiveCrowdGain({
          crowdLevel: this.settings.crowdLevel,
          venue: this.settings.venue,
          musicRms: inputRms,
          active: true,
          smoothedEnergyNorm: this.crowdSmoothedEnergy,
        })
      : { gain: 0, surgeMultiplier: 1, energyNorm: 0 };

    return {
      inputRms,
      inputDbfs: rmsToDbfs(inputRms),
      outputRms,
      outputDbfs: rmsToDbfs(outputRms),
      crowdEnergyNorm: crowdState.energyNorm,
      crowdSurgeMultiplier: crowdState.surgeMultiplier,
      crowdGain: crowdState.gain,
      active: params.active,
      bypassed: this.bypassed,
      playing: this.playing,
      params,
    };
  }

  /** 彻底销毁处理器：停止所有定时器与声浪循环、解绑媒体事件、断开全部 Web Audio 节点并释放缓存 */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.irSwapTimer !== null) {
      clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }
    this.irSwapSeq += 1;

    if (this.crowdStopTimer !== null) {
      clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }
    if (this.reactivePollTimer !== null) {
      clearInterval(this.reactivePollTimer);
      this.reactivePollTimer = null;
    }

    if (this.crowdSource) {
      try {
        this.crowdSource.stop();
        this.crowdSource.disconnect();
      } catch {
        // 忽略
      }
      this.crowdSource = null;
    }

    this.cleanupMediaElementBinding();
    for (const src of this.connectedSources) {
      try {
        src.disconnect(this.input);
      } catch {
        // 忽略
      }
    }
    this.connectedSources.clear();

    for (const node of this.graph.allNodes) {
      try {
        node.disconnect();
      } catch {
        // 忽略
      }
    }

    this.irCache.clear();
    this.irPending.clear();
    this.crowdBuffer = null;
    this.crowdBufferPromise = null;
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

  private isCrowdAudible(): boolean {
    return (
      !this.disposed &&
      this.settings.enabled &&
      !this.bypassed &&
      this.playing &&
      this.settings.crowdLevel > 0.001
    );
  }

  private syncReactivePollTimer(): void {
    const shouldPoll =
      this.reactivePollIntervalMs > 0 && this.isCrowdAudible();
    if (!shouldPoll) {
      if (this.reactivePollTimer !== null) {
        clearInterval(this.reactivePollTimer);
        this.reactivePollTimer = null;
      }
      this.crowdLastPollMs = 0;
      return;
    }
    if (this.reactivePollTimer === null) {
      this.crowdLastPollMs = nowPerfMs();
      this.reactivePollTimer = setInterval(() => {
        this.updateCrowdEnvelope();
      }, this.reactivePollIntervalMs);
    }
  }

  private ensureVenueIrAsync(venue: ConcertVenueId): Promise<AudioBuffer> {
    const cached = this.irCache.get(venue);
    if (cached) return Promise.resolve(cached);

    const existing = this.irPending.get(venue);
    if (existing) return existing;

    const promise = synthesizeConcertVenueImpulseAsync(
      venue,
      this.context.sampleRate,
      {
        sliceBudgetMs: 1.5,
        allowYield: true,
      }
    )
      .then((ir) => {
        const buffer = this.context.createBuffer(
          2,
          ir.left.length,
          ir.sampleRate
        );
        buffer.getChannelData(0).set(ir.left);
        buffer.getChannelData(1).set(ir.right);
        if (!this.disposed) {
          this.irCache.set(venue, buffer);
        }
        return buffer;
      })
      .finally(() => {
        if (this.irPending.get(venue) === promise) {
          this.irPending.delete(venue);
        }
      });

    this.irPending.set(venue, promise);
    return promise;
  }

  private ensureCrowdBufferAsync(): Promise<AudioBuffer> {
    if (this.crowdBuffer) return Promise.resolve(this.crowdBuffer);
    if (this.crowdBufferPromise) return this.crowdBufferPromise;

    const promise = synthesizeStadiumCrowdSamplesAsync(
      this.context.sampleRate,
      {
        sliceBudgetMs: 1.5,
        allowYield: true,
      }
    )
      .then((crowd) => {
        let buffer: AudioBuffer;
        try {
          buffer = this.context.createBuffer(
            2,
            crowd.left.length,
            crowd.sampleRate
          );
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        } catch {
          // 兼容极少数不支持低于上下文采样率的浏览器 AudioContext
          buffer = this.context.createBuffer(
            2,
            crowd.left.length,
            this.context.sampleRate
          );
          buffer.getChannelData(0).set(crowd.left);
          buffer.getChannelData(1).set(crowd.right);
        }
        if (!this.disposed) {
          this.crowdBuffer = buffer;
        }
        return buffer;
      })
      .catch((err) => {
        if (this.crowdBufferPromise === promise) {
          this.crowdBufferPromise = null;
        }
        throw err;
      });

    this.crowdBufferPromise = promise;
    return promise;
  }

  /**
   * 18ms 微淡出无爆音切换场馆 ConvolverNode 脉冲缓冲：
   * 先将湿声增益线性淡出至 0，切入新场馆脉冲（严格保持 `normalize = false`），再 30ms 平滑淡入。
   */
  private swapConvolverBufferSmoothly(
    ir: AudioBuffer,
    targetWetGain: number,
    immediate: boolean
  ): void {
    if (this.disposed) return;
    if (this.irSwapTimer !== null) {
      clearTimeout(this.irSwapTimer);
      this.irSwapTimer = null;
    }

    const now = this.context.currentTime;
    const currentWet = this.graph.reverbWetGain.gain.value;
    const needsSwap = this.graph.convolver.buffer !== ir;

    if (
      needsSwap &&
      !immediate &&
      this.graph.convolver.buffer !== null &&
      currentWet > 0.01
    ) {
      const seq = ++this.irSwapSeq;
      try {
        anchorAudioParam(this.graph.reverbWetGain.gain, now, currentWet);
        this.graph.reverbWetGain.gain.linearRampToValueAtTime(0, now + 0.018);
      } catch {
        this.graph.reverbWetGain.gain.value = 0;
      }

      this.irSwapTimer = setTimeout(() => {
        this.irSwapTimer = null;
        if (this.disposed || seq !== this.irSwapSeq) return;
        const liveDsp = solveConcertAcousticParams(
          this.settings,
          this.bypassed
        );
        if (!liveDsp.active) return;
        try {
          this.graph.convolver.normalize = false;
          this.graph.convolver.buffer = ir;
        } catch {
          // 忽略
        }
        const tNow = this.context.currentTime;
        try {
          anchorAudioParam(this.graph.reverbWetGain.gain, tNow, 0);
          this.graph.reverbWetGain.gain.linearRampToValueAtTime(
            liveDsp.reverb.wetGain,
            tNow + 0.03
          );
        } catch {
          this.graph.reverbWetGain.gain.value = liveDsp.reverb.wetGain;
        }
      }, 20);
      return;
    }

    if (needsSwap) {
      try {
        this.graph.convolver.normalize = false;
        this.graph.convolver.buffer = ir;
      } catch {
        // 忽略
      }
    }

    try {
      anchorAudioParam(this.graph.reverbWetGain.gain, now, currentWet);
      if (immediate) {
        this.graph.reverbWetGain.gain.setValueAtTime(targetWetGain, now);
      } else {
        this.graph.reverbWetGain.gain.setTargetAtTime(
          targetWetGain,
          now,
          0.025
        );
      }
    } catch {
      this.graph.reverbWetGain.gain.value = targetWetGain;
    }
  }

  private applyParamsSmoothly(immediate = false, overrideTau?: number): void {
    if (this.disposed) return;
    const now = this.context.currentTime;
    const tau = overrideTau ?? 0.026;
    const dsp = solveConcertAcousticParams(this.settings, this.bypassed);

    const setParam = (param: AudioParam, value: number, fallback = 0) => {
      try {
        anchorAudioParam(param, now, fallback);
        if (immediate) {
          param.setValueAtTime(value, now);
        } else {
          param.setTargetAtTime(value, now, tau);
        }
      } catch {
        param.value = value;
      }
    };

    // 并行零相位染色旁路交叉门控
    setParam(this.graph.bypassGain.gain, dsp.bypassGain, 1);
    setParam(this.graph.activeInGain.gain, dsp.activeGain, 0);
    setParam(this.graph.wetOutGain.gain, dsp.activeGain, 0);

    // 第一级：线阵主扩 PA 与双 18 寸超低音音墙
    setParam(this.graph.headroomGain.gain, dsp.pa.headroomLinear, 1);
    setParam(this.graph.subWallFilter.gain, dsp.pa.subWallDb, 0);
    setParam(this.graph.mudCutFilter.gain, dsp.pa.mudCutDb, 0);
    setParam(this.graph.hornPresenceFilter.gain, dsp.pa.hornPresenceDb, 0);
    setParam(this.graph.airAbsorptionFilter.gain, dsp.pa.airAbsorptionDb, 0);

    // 第二级：M/S 脱箱前置舞台投射与差异化场馆发送矩阵
    setParam(this.graph.midDirectGain.gain, dsp.stage.midDirectGain, 1);
    setParam(this.graph.sideGain.gain, dsp.stage.sideWidth, 1);
    setParam(this.graph.sideBassAnchor.gain, dsp.stage.sideBassAnchorDb, 0);
    setParam(this.graph.frontArrivalGain.gain, dsp.stage.frontArrivalGain, 0);
    setParam(
      this.graph.venueSendMidGain.gain,
      dsp.stage.venueSendMidGain,
      0
    );
    setParam(
      this.graph.venueSendSideGain.gain,
      dsp.stage.venueSendSideGain,
      0
    );

    // 第三级 A：343 m/s 看台交叉回声网络
    setParam(this.graph.slapDelayL.delayTime, dsp.slapback.delayLeftSec, 0.096);
    setParam(
      this.graph.slapDelayR.delayTime,
      dsp.slapback.delayRightSec,
      0.114
    );
    setParam(this.graph.slapFbLtoR.gain, dsp.slapback.feedback, 0);
    setParam(this.graph.slapFbRtoL.gain, dsp.slapback.feedback, 0);
    setParam(this.graph.slapbackMixGain.gain, dsp.slapback.mixGain, 0);

    // 第三级 B & 第四级：物理场馆卷积混响与席位距离预延迟
    setParam(
      this.graph.reverbPreDelay.delayTime,
      dsp.reverb.extraPreDelaySec,
      0
    );

    if (!dsp.active) {
      if (this.irSwapTimer !== null) {
        clearTimeout(this.irSwapTimer);
        this.irSwapTimer = null;
      }
      this.irSwapSeq += 1;
      setParam(this.graph.reverbWetGain.gain, 0, 0);
    } else {
      const targetVenue = dsp.venue;
      const cachedIr = this.irCache.get(targetVenue);
      if (cachedIr) {
        this.swapConvolverBufferSmoothly(
          cachedIr,
          dsp.reverb.wetGain,
          immediate
        );
      } else {
        const seq = ++this.irSwapSeq;
        void this.ensureVenueIrAsync(targetVenue)
          .then((ir) => {
            if (this.disposed || seq !== this.irSwapSeq) return;
            const liveDsp = solveConcertAcousticParams(
              this.settings,
              this.bypassed
            );
            if (!liveDsp.active || liveDsp.venue !== targetVenue) return;
            this.swapConvolverBufferSmoothly(ir, liveDsp.reverb.wetGain, false);
          })
          .catch(() => {
            // 忽略已取消的异步合成
          });
      }
    }

    // 第五级：万人现场声浪启停与轮询管理
    this.syncCrowdPlayback(immediate);
    this.syncReactivePollTimer();
  }

  private syncCrowdPlayback(immediate = false): void {
    if (this.disposed) return;
    const now = this.context.currentTime;
    const audible = this.isCrowdAudible();

    if (!audible) {
      try {
        const cur = this.graph.crowdGain.gain.value;
        anchorAudioParam(this.graph.crowdGain.gain, now, cur);
        if (immediate) {
          this.graph.crowdGain.gain.setValueAtTime(0, now);
        } else {
          // 暂停/旁路/关闭时 120ms 内丝滑静默淡出
          this.graph.crowdGain.gain.linearRampToValueAtTime(0, now + 0.12);
        }
      } catch {
        this.graph.crowdGain.gain.value = 0;
      }

      if (this.crowdSource && this.crowdStopTimer === null) {
        this.crowdStopTimer = setTimeout(() => {
          this.crowdStopTimer = null;
          if (!this.isCrowdAudible() && this.crowdSource) {
            try {
              this.crowdSource.stop();
              this.crowdSource.disconnect();
            } catch {
              // 忽略
            }
            this.crowdSource = null;
          }
        }, 180);
      }
      this.lastReactiveResult = { gain: 0, surgeMultiplier: 1, energyNorm: 0 };
      return;
    }

    if (this.crowdStopTimer !== null) {
      clearTimeout(this.crowdStopTimer);
      this.crowdStopTimer = null;
    }

    const reactive = computeReactiveCrowdGain({
      crowdLevel: this.settings.crowdLevel,
      venue: this.settings.venue,
      musicRms: 0,
      active: true,
      smoothedEnergyNorm: this.crowdSmoothedEnergy,
    });
    this.lastReactiveResult = reactive;

    const startAndFadeIn = (buffer: AudioBuffer) => {
      if (this.disposed || !this.isCrowdAudible()) return;
      if (!this.crowdSource) {
        const src = this.context.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(this.graph.crowdGain);
        try {
          src.start(0);
          this.crowdSource = src;
        } catch {
          try {
            src.disconnect();
          } catch {
            // 忽略
          }
          return;
        }
      }
      const tNow = this.context.currentTime;
      const liveReactive = computeReactiveCrowdGain({
        crowdLevel: this.settings.crowdLevel,
        venue: this.settings.venue,
        musicRms: 0,
        active: true,
        smoothedEnergyNorm: this.crowdSmoothedEnergy,
      });
      this.lastReactiveResult = liveReactive;
      try {
        anchorAudioParam(
          this.graph.crowdGain.gain,
          tNow,
          this.graph.crowdGain.gain.value
        );
        this.graph.crowdGain.gain.setTargetAtTime(liveReactive.gain, tNow, 0.11);
      } catch {
        this.graph.crowdGain.gain.value = liveReactive.gain;
      }
    };

    if (this.crowdBuffer) {
      startAndFadeIn(this.crowdBuffer);
      try {
        anchorAudioParam(
          this.graph.crowdGain.gain,
          now,
          this.graph.crowdGain.gain.value
        );
        this.graph.crowdGain.gain.setTargetAtTime(
          reactive.gain,
          now,
          immediate ? 0.02 : 0.075
        );
      } catch {
        this.graph.crowdGain.gain.value = reactive.gain;
      }
    } else {
      void this.ensureCrowdBufferAsync()
        .then((buf) => startAndFadeIn(buf))
        .catch(() => {
          // 忽略
        });
    }
  }
}

// ---------------------------------------------------------------------------
// 离线渲染预计算副歌万人声浪自动化曲线 + OfflineAudioContext 极速渲染器
// ---------------------------------------------------------------------------

/**
 * 基于干声 PCM 数据预计算离线渲染所需的「音乐前级短时 RMS -> 万人声浪动态沸腾」时间轴自动化关键帧。
 *
 * 特点：
 * - 完全纯数学离线运算（无需浏览器上下文，可直接在 Node 环境下单元测试）；
 * - 每 `hopSec`（默认 0.1s）扫描前级立体声 RMS，经非对称平滑包络驱动声浪随副歌起伏；
 * - 音乐正文结束后在混响余韵段平滑衰减归零，杜绝结尾戛然而止。
 */
export function computeOfflineCrowdAutomationCurve(
  channels: readonly Float32Array[],
  sampleRate: number,
  settings: Partial<ConcertModeSettings>,
  totalDurationSec: number,
  hopSec = 0.1
): OfflineCrowdAutomationPoint[] {
  const dsp = solveConcertAcousticParams(settings, false);
  if (!dsp.active || !dsp.crowd.enabled || channels.length === 0) {
    return [{ timeSec: 0, gain: 0, energyNorm: 0, surgeMultiplier: 1 }];
  }

  const sr = Math.max(8000, sampleRate);
  const hop = Math.max(0.025, Math.min(0.5, hopSec));
  const hopSamples = Math.max(64, Math.floor(sr * hop));
  const sourceSamples = channels[0].length;
  const sourceDurationSec = sourceSamples / sr;
  const safeTotalSec = Math.max(sourceDurationSec, totalDurationSec);
  const chCount = Math.min(2, channels.length);

  const points: OfflineCrowdAutomationPoint[] = [];
  let smoothedEnergy = 0.2;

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
    smoothedEnergy = stepConcertCrowdEnvelope(
      smoothedEnergy,
      targetEnergy,
      frameCount / sr
    );
    const reactive = computeReactiveCrowdGain({
      crowdLevel: dsp.crowd.level,
      venue: dsp.venue,
      musicRms: rms,
      active: true,
      smoothedEnergyNorm: smoothedEnergy,
    });
    points.push({
      timeSec: offset / sr,
      gain: reactive.gain,
      energyNorm: reactive.energyNorm,
      surgeMultiplier: reactive.surgeMultiplier,
    });
  }

  // 在结尾场馆余韵阶段优雅淡出万人声浪至 0
  const tailAvailable = Math.max(0, safeTotalSec - sourceDurationSec);
  const fadeOutSec = Math.min(1.35, Math.max(0.18, tailAvailable * 0.6));
  const fadeEndTime = Math.min(safeTotalSec, sourceDurationSec + fadeOutSec);

  if (points.length === 0) {
    points.push({ timeSec: 0, gain: 0, energyNorm: 0, surgeMultiplier: 1 });
  } else {
    points.push({
      timeSec: fadeEndTime,
      gain: 0,
      energyNorm: 0,
      surgeMultiplier: 1,
    });
    if (safeTotalSec > fadeEndTime + 0.01) {
      points.push({
        timeSec: safeTotalSec,
        gain: 0,
        energyNorm: 0,
        surgeMultiplier: 1,
      });
    }
  }

  return points;
}

/**
 * 基于浏览器原生 `OfflineAudioContext` 将任意干声 `AudioBuffer` 极速离线渲染为五级物理声学演唱会现场版。
 *
 * 完整复刻实时处理器全部五级拓扑：
 * - 第一级：40Hz 次声保护 / 66Hz 双 18 寸超低音音墙 / 265Hz 去闷 / 3150Hz 线阵号角 / 9000Hz 空气吸声 + 自动防削波 Preamp；
 * - 第二级：M/S 脱箱前置舞台（13.5ms / 13.82ms 耳廓早到达 + 145Hz 低频锁中 + 0.56M / 1.22S 差异化场馆发送）；
 * - 第三/四级：343m/s 看台立体声交叉回声 + Parseval L2 校准物理场馆脉冲卷积（`normalize = false`）+ 席位距离透视；
 * - 第五级：预计算前级短时 RMS 包络自动化驱动 14s 四共振峰万人声浪随副歌沸腾，并在尾部保留场馆混响自然余韵渐弱淡出。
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
  const dsp = solveConcertAcousticParams(resolvedSettings, false);

  const sampleRate = sourceBuffer.sampleRate;
  const sourceDurationSec = sourceBuffer.length / sampleRate;
  const tailDurationSec = dsp.active
    ? Math.max(
        0,
        options.tailDurationSec ??
          Math.min(
            4.2,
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
  const graph = buildConcertAudioSubgraph(offlineCtx, {
    enableSafetyLimiter: options.enableSafetyLimiter !== false,
    enableAnalysers: false,
  });

  // 挂载干声源
  const musicSource = offlineCtx.createBufferSource();
  musicSource.buffer = sourceBuffer;
  musicSource.connect(graph.input);
  graph.output.connect(offlineCtx.destination);

  // 写入静态五级声学参数
  graph.bypassGain.gain.setValueAtTime(dsp.bypassGain, 0);
  graph.activeInGain.gain.setValueAtTime(dsp.activeGain, 0);
  graph.wetOutGain.gain.setValueAtTime(dsp.activeGain, 0);

  graph.headroomGain.gain.setValueAtTime(dsp.pa.headroomLinear, 0);
  graph.subWallFilter.gain.setValueAtTime(dsp.pa.subWallDb, 0);
  graph.mudCutFilter.gain.setValueAtTime(dsp.pa.mudCutDb, 0);
  graph.hornPresenceFilter.gain.setValueAtTime(dsp.pa.hornPresenceDb, 0);
  graph.airAbsorptionFilter.gain.setValueAtTime(dsp.pa.airAbsorptionDb, 0);

  graph.midDirectGain.gain.setValueAtTime(dsp.stage.midDirectGain, 0);
  graph.sideGain.gain.setValueAtTime(dsp.stage.sideWidth, 0);
  graph.sideBassAnchor.gain.setValueAtTime(dsp.stage.sideBassAnchorDb, 0);
  graph.frontArrivalGain.gain.setValueAtTime(dsp.stage.frontArrivalGain, 0);
  graph.venueSendMidGain.gain.setValueAtTime(dsp.stage.venueSendMidGain, 0);
  graph.venueSendSideGain.gain.setValueAtTime(dsp.stage.venueSendSideGain, 0);

  graph.slapDelayL.delayTime.setValueAtTime(dsp.slapback.delayLeftSec, 0);
  graph.slapDelayR.delayTime.setValueAtTime(dsp.slapback.delayRightSec, 0);
  graph.slapFbLtoR.gain.setValueAtTime(dsp.slapback.feedback, 0);
  graph.slapFbRtoL.gain.setValueAtTime(dsp.slapback.feedback, 0);
  graph.slapbackMixGain.gain.setValueAtTime(dsp.slapback.mixGain, 0);

  graph.reverbPreDelay.delayTime.setValueAtTime(dsp.reverb.extraPreDelaySec, 0);
  graph.reverbWetGain.gain.setValueAtTime(dsp.reverb.wetGain, 0);

  if (dsp.active) {
    // 合成场馆物理脉冲响应（IR）并加载至 ConvolverNode（normalize = false）
    const ir = await synthesizeConcertVenueImpulseAsync(dsp.venue, sampleRate, {
      sliceBudgetMs: 4,
      allowYield: true,
    });
    const irBuffer = offlineCtx.createBuffer(2, ir.left.length, ir.sampleRate);
    irBuffer.getChannelData(0).set(ir.left);
    irBuffer.getChannelData(1).set(ir.right);
    graph.convolver.normalize = false;
    graph.convolver.buffer = irBuffer;
    reportProgress(0.32);

    // 若开启万人现场声浪，预计算整首曲目的前级 RMS 副歌沸腾包络并自动化调制声浪增益
    if (dsp.crowd.enabled) {
      const crowd = await synthesizeStadiumCrowdSamplesAsync(sampleRate, {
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

      const rawChannels: Float32Array[] = [];
      for (let ch = 0; ch < Math.min(2, sourceBuffer.numberOfChannels); ch++) {
        rawChannels.push(sourceBuffer.getChannelData(ch));
      }
      const curve = computeOfflineCrowdAutomationCurve(
        rawChannels,
        sampleRate,
        resolvedSettings,
        totalDurationSec,
        0.1
      );

      graph.crowdGain.gain.setValueAtTime(curve[0]?.gain ?? 0, 0);
      for (let i = 1; i < curve.length; i++) {
        graph.crowdGain.gain.linearRampToValueAtTime(
          curve[i].gain,
          curve[i].timeSec
        );
      }

      const crowdSource = offlineCtx.createBufferSource();
      crowdSource.buffer = crowdAudioBuf;
      crowdSource.loop = true;
      crowdSource.connect(graph.crowdGain);
      crowdSource.start(0);
      crowdSource.stop(totalDurationSec);
    }
    reportProgress(0.55);

    // 尾部混响自然余韵渐弱淡出，确保 WAV 结尾丝滑归零无爆音
    const fadeOutSec = Math.min(
      tailDurationSec * 0.85,
      Math.max(0, options.tailFadeOutSec ?? 0.45)
    );
    if (fadeOutSec > 0.02) {
      const fadeStart = Math.max(
        sourceDurationSec,
        totalDurationSec - fadeOutSec
      );
      graph.output.gain.setValueAtTime(1, fadeStart);
      graph.output.gain.linearRampToValueAtTime(0, totalDurationSec);
    }
  } else {
    reportProgress(0.55);
  }

  musicSource.start(0);
  reportProgress(0.68);

  const rendered = await offlineCtx.startRendering();
  reportProgress(1);
  return rendered;
}
