/**
 * 演唱会现场声场引擎（LiveConcertEngine）统一导出入口
 *
 * 100% 零运行时依赖、纯原生 Web Audio API 实现的五级物理声学演唱会现场声场 SDK：
 * - 核心物理声学求解与脉冲/声浪离线合成：`./concertEngine.ts`
 * - 即插即用实时处理器与离线极速渲染器：`./concertAudioGraph.ts`
 * - 16/24/32-bit 录音室级 WAV 无损编码器：`./wavExporter.ts`
 */

// 1. 核心物理声学参数求解、三大场馆脉冲响应（IR）与 14s 万人现场声浪合成器
export {
  CONCERT_CROWD_DURATION_SEC,
  CONCERT_CROWD_FORMANT_HZ,
  CONCERT_CROWD_MAX_SAMPLE_RATE,
  CONCERT_MODE_DEFAULTS,
  CONCERT_SPEED_OF_SOUND_MPS,
  CONCERT_VENUES,
  clampConcertUnit,
  computeConcertCrowdReactiveGain,
  computeConcertDspParams,
  computeConcertMusicEnergyNorm,
  computeConcertPaResponseDb,
  computeReactiveCrowdGain,
  estimateConcertStageDistanceMeters,
  formatConcertSeatLabel,
  getConcertVenueMeta,
  isConcertVenueId,
  normalizeConcertSettings,
  solveConcertAcousticParams,
  stepConcertCrowdEnvelope,
  synthesizeConcertCrowdSamples,
  synthesizeConcertCrowdSamplesAsync,
  synthesizeConcertVenueImpulseAsync,
  synthesizeConcertVenueImpulseSamples,
  synthesizeStadiumCrowdSamples,
  synthesizeStadiumCrowdSamplesAsync,
} from './concertEngine.ts';

export type {
  ConcertAcousticParams,
  ConcertCrowdBufferResult,
  ConcertCrowdParams,
  ConcertCrowdReactiveInput,
  ConcertCrowdReactiveResult,
  ConcertDspParams,
  ConcertModeSettings,
  ConcertPaParams,
  ConcertPerspectiveParams,
  ConcertReverbParams,
  ConcertSlapbackParams,
  ConcertStageParams,
  ConcertSynthesisOptions,
  ConcertVenueId,
  ConcertVenueImpulseResult,
  ConcertVenueMeta,
} from './concertEngine.ts';

// 2. 独立即插即用 Web Audio 处理器与 OfflineAudioContext 离线渲染器
export {
  LiveConcertProcessor,
  computeOfflineCrowdAutomationCurve,
  renderConcertOffline,
} from './concertAudioGraph.ts';

export type {
  ConcertRealtimeTelemetry,
  ConnectMediaElementOptions,
  LiveConcertProcessorOptions,
  OfflineCrowdAutomationPoint,
  RenderConcertOfflineOptions,
} from './concertAudioGraph.ts';

// 3. 零依赖高保真 16-bit / 24-bit / 32-bit Float WAV 编码与解析器
export {
  buildConcertWavFilename,
  decodeWavBufferToChannels,
  encodeAudioBufferToWavBlob,
  encodeAudioBufferToWavBuffer,
  encodePcmChannelsToWavBuffer,
  parseWavHeader,
  softLimitWavSample,
} from './wavExporter.ts';

export type {
  DecodedWavData,
  WavBitDepth,
  WavClippingMode,
  WavExportOptions,
  WavHeaderInfo,
} from './wavExporter.ts';
