/**
 * 演唱会现场声场引擎（LiveConcertEngine v2.0）统一导出入口
 *
 * 100% 零运行时依赖、纯原生 Web Audio API 实现的七级物理声学 BRIR 演唱会现场声场 SDK：
 * - 2D 建筑级三大场馆选座几何与双耳测距引擎：`./seatGeometry.ts`
 * - 核心七级物理声学求解器（含最远端五大真实现场扩声支柱、三档现场风格、4 层声带谐波人声声浪与 ISO 3382 体检）：`./concertEngine.ts`
 * - 七级全通扩散实时子图控制器、即插即用处理器与离线极速渲染器：`./concertAudioGraph.ts`
 * - 16/24/32-bit 录音室级 WAV 无损编码器：`./wavExporter.ts`
 *
 * 完整保留 v1 全部导出函数、类与类型别名，确保 100% 向下兼容。
 */

// 1. 2D 建筑级场馆选座几何与双耳方位角遥测引擎（v2 新增）
export {
  ARENA_STAGE_GEOMETRY,
  CONCERT_VENUE_DEFAULT_SEATS,
  SOFI_ERAS_STAGE_GEOMETRY,
  arenaBowlPoint,
  clampSeatToVenue,
  getDefaultSeatForVenue,
  getVenueSeatBlocks,
  getVenueSeatFacingVector,
  getVenueSections,
  resolveConcertSeatTelemetry,
  seatCoordFromLegacyDistance,
  sofiBowlPoint,
} from './seatGeometry.ts';

export type {
  ConcertElevationTier,
  ConcertSeatCoord,
  ConcertSeatPolygonBlock,
  ConcertSeatTelemetry,
  ConcertSectionVisualGroup,
  ConcertVenueSection,
  SeatPoint2D,
  SeatSegment2D,
} from './seatGeometry.ts';

// 2. 核心七级物理声学求解器、最远端五大声学支柱、三档风格、脉冲响应（IR）与 4 层人声声浪合成器（含 v1 全量兼容导出）
export {
  CONCERT_ACOUSTIC_PROFILES,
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
  computeWoodworthItdSec,
  estimateConcertStageDistanceMeters,
  formatConcertSeatLabel,
  getConcertVenueMeta,
  isConcertAcousticProfile,
  isConcertVenueId,
  measureImpulseAcousticMetrics,
  normalizeConcertSettings,
  solveConcertAcousticParams,
  stepConcertCrowdDynamicState,
  stepConcertCrowdEnvelope,
  stepConcertReverbDucker,
  synthesizeConcertCrowdSamples,
  synthesizeConcertCrowdSamplesAsync,
  synthesizeConcertVenueImpulseAsync,
  synthesizeConcertVenueImpulseSamples,
  synthesizeStadiumCrowdSamples,
  synthesizeStadiumCrowdSamplesAsync,
} from './concertEngine.ts';

export type {
  ConcertAcousticParams,
  ConcertAcousticProfile,
  ConcertAcousticProfileMeta,
  ConcertBinauralParams,
  ConcertCrowdBufferResult,
  ConcertCrowdDynamicState,
  ConcertCrowdParams,
  ConcertCrowdReactiveInput,
  ConcertCrowdReactiveResult,
  ConcertDspParams,
  ConcertEarlyReflectionsParams,
  ConcertImpulseAcousticMetrics,
  ConcertModeSettings,
  ConcertPaParams,
  ConcertPerspectiveParams,
  ConcertReverbDuckerParams,
  ConcertReverbDuckerState,
  ConcertReverbParams,
  ConcertSlapbackParams,
  ConcertStadiumEchoParams,
  ConcertStageParams,
  ConcertSynthesisOptions,
  ConcertVenueId,
  ConcertVenueImpulseResult,
  ConcertVenueMeta,
} from './concertEngine.ts';

// 3. 七级全通扩散 Web Audio 子图、即插即用实时处理器与 OfflineAudioContext 离线渲染器
export {
  ConcertWebAudioSubgraph,
  LiveConcertProcessor,
  computeOfflineCrowdAutomationCurve,
  computeOfflineReverbDuckerAutomationCurve,
  renderConcertOffline,
} from './concertAudioGraph.ts';

export type {
  ConcertAudioParamAnchorFn,
  ConcertRealtimeTelemetry,
  ConcertWebAudioSubgraphOptions,
  ConnectMediaElementOptions,
  LiveConcertProcessorOptions,
  OfflineCrowdAutomationPoint,
  OfflineReverbDuckerAutomationPoint,
  RenderConcertOfflineOptions,
} from './concertAudioGraph.ts';

// 4. 零依赖高保真 16-bit / 24-bit / 32-bit Float WAV 编码与解析器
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
  ConcertWavFilenameExtra,
  DecodedWavData,
  WavBitDepth,
  WavClippingMode,
  WavExportOptions,
  WavHeaderInfo,
} from './wavExporter.ts';
