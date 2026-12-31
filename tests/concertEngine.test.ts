/**
 * 演唱会现场声场引擎 —— 零外部依赖全量自执行单元测试套件
 *
 * 运行方式：
 *   node --experimental-strip-types tests/concertEngine.test.ts
 *
 * 覆盖 16 组硬核物理声学、脉冲合成、万人声浪、WAV 编解码与 Web Audio 子图契约测试：
 * 1. 关闭与 A/B 盲听旁路 100% 零相位染色直通校验
 * 2. 第一级线阵 PA（40Hz / 66Hz / 265Hz / 3150Hz / 9000Hz）单调物理规律与防削波预衰减
 * 3. 第二级 M/S 舞台展宽、145Hz 低频锁中、耳廓早到达与 0.56M+1.22S 发送矩阵
 * 4. 第三/四级 343m/s 看台交叉回声与听众席位多维空间透视插值
 * 5. 三大场馆（Livehouse / 体育馆 / 体育场）物理脉冲 IR 基础声学体检
 * 6. 跨采样率（44.1kHz / 48kHz / 96kHz / 192kHz）Parseval L2 能量恒定校准精度
 * 7. 同步与时间分片异步场馆 IR 逐采样 100% 确定性一致校验
 * 8. 14 秒四共振峰万人现场声浪无缝循环、零直流与双耳去相关校验
 * 9. 万人现场声浪人声共振峰频谱能量集中度（DFT 频带检验）与同步/异步一致校验
 * 10. 音乐短时 RMS -> 万人声浪副歌沸腾包络曲线与非对称攻/释惯性校验
 * 11. 离线渲染副歌声浪自动化曲线（安静前奏 -> 副歌高潮 -> 余韵淡出归零）
 * 12. 16-bit PCM WAV RIFF 头文件与开/关 TPDF 抖动采样往返精度校验
 * 13. 24-bit PCM（默认录音室高保真）WAV 头文件、负值二补码边界与超高精度往返校验
 * 14. 32-bit IEEE Float WAV（formatTag = 3）零损浮点往返校验
 * 15. WAV 透明软拐点防削波保护（<=0.99 严格无损，>1.0 平滑限幅不爆音）
 * 16. LiveConcertProcessor 完整 Web Audio 图连接、零损旁路、18ms 换场馆 IR、遥测与 dispose 清理校验
 */

import {
  CONCERT_CROWD_DURATION_SEC,
  CONCERT_CROWD_FORMANT_HZ,
  CONCERT_CROWD_MAX_SAMPLE_RATE,
  CONCERT_MODE_DEFAULTS,
  CONCERT_SPEED_OF_SOUND_MPS,
  CONCERT_VENUES,
  LiveConcertProcessor,
  buildConcertWavFilename,
  computeConcertMusicEnergyNorm,
  computeConcertPaResponseDb,
  computeOfflineCrowdAutomationCurve,
  computeReactiveCrowdGain,
  decodeWavBufferToChannels,
  encodePcmChannelsToWavBuffer,
  estimateConcertStageDistanceMeters,
  formatConcertSeatLabel,
  parseWavHeader,
  softLimitWavSample,
  solveConcertAcousticParams,
  stepConcertCrowdEnvelope,
  synthesizeConcertVenueImpulseAsync,
  synthesizeConcertVenueImpulseSamples,
  synthesizeStadiumCrowdSamples,
  synthesizeStadiumCrowdSamplesAsync,
  type ConcertVenueId,
} from '../src/index.ts';

// ---------------------------------------------------------------------------
// 轻量零依赖测试断言框架
// ---------------------------------------------------------------------------

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`断言失败：${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      `断言失败：${message}（实际值=${String(actual)}，期望值=${String(expected)}）`
    );
  }
}

function assertApprox(
  actual: number,
  expected: number,
  tolerance: number,
  message: string
): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tolerance) {
    throw new Error(
      `断言失败：${message}（实际值=${actual}，期望值=${expected}，允许误差=${tolerance}）`
    );
  }
}

function assertFiniteArray(arr: Float32Array, label: string): void {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      throw new Error(`断言失败：${label} 在索引 ${i} 出现非法值 ${arr[i]}`);
    }
  }
}

/** 计算指定频率带 DFT 平均功率（用于验证四共振峰人声能量分布） */
function measureBandPowerDft(
  signal: Float32Array,
  sampleRate: number,
  freqsHz: readonly number[]
): number {
  const n = Math.min(signal.length, 16384);
  let totalPower = 0;
  for (const freq of freqsHz) {
    const omega = (2 * Math.PI * freq) / sampleRate;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const angle = omega * i;
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
      const x = signal[i] * w;
      re += x * Math.cos(angle);
      im -= x * Math.sin(angle);
    }
    totalPower += (re * re + im * im) / (n * n);
  }
  return totalPower / Math.max(1, freqsHz.length);
}

// ---------------------------------------------------------------------------
// 轻量内存 Mock AudioContext（用于验证 LiveConcertProcessor 节点图与契约行为）
// ---------------------------------------------------------------------------

class MockAudioParam {
  public value: number;
  public readonly history: Array<{ op: string; value: number; time: number }> =
    [];

  constructor(initial = 0) {
    this.value = initial;
  }

  public setValueAtTime(value: number, startTime: number): this {
    this.value = value;
    this.history.push({ op: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.history.push({ op: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public setTargetAtTime(
    target: number,
    startTime: number,
    _timeConstant: number
  ): this {
    this.value = target;
    this.history.push({ op: 'setTargetAtTime', value: target, time: startTime });
    return this;
  }

  public cancelScheduledValues(_cancelTime: number): this {
    return this;
  }

  public cancelAndHoldAtTime(_cancelTime: number): this {
    return this;
  }
}

class MockAudioNode {
  public readonly connections = new Set<MockAudioNode>();
  public disconnected = false;

  public connect(dest: MockAudioNode): MockAudioNode {
    this.connections.add(dest);
    return dest;
  }

  public disconnect(dest?: MockAudioNode): void {
    if (dest) {
      this.connections.delete(dest);
    } else {
      this.connections.clear();
      this.disconnected = true;
    }
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam(1);
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'peaking';
  public readonly frequency = new MockAudioParam(350);
  public readonly Q = new MockAudioParam(1);
  public readonly gain = new MockAudioParam(0);
}

class MockDelayNode extends MockAudioNode {
  public readonly delayTime = new MockAudioParam(0);
}

class MockConvolverNode extends MockAudioNode {
  public normalize = true;
  public buffer: AudioBuffer | null = null;
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold = new MockAudioParam(-24);
  public readonly knee = new MockAudioParam(30);
  public readonly ratio = new MockAudioParam(12);
  public readonly attack = new MockAudioParam(0.003);
  public readonly release = new MockAudioParam(0.25);
}

class MockAnalyserNode extends MockAudioNode {
  public fftSize = 256;
  public smoothingTimeConstant = 0.8;
  public testSignalAmplitude = 0;

  public getFloatTimeDomainData(array: Float32Array): void {
    for (let i = 0; i < array.length; i++) {
      array[i] = this.testSignalAmplitude * Math.sin((i / array.length) * Math.PI * 4);
    }
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public started = false;
  public stopped = false;

  public start(_when = 0): void {
    this.started = true;
  }

  public stop(_when = 0): void {
    this.stopped = true;
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array<ArrayBuffer>[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = [];
    for (let ch = 0; ch < numberOfChannels; ch++) {
      this.channels.push(new Float32Array(new ArrayBuffer(length * 4)));
    }
  }

  public getChannelData(channel: number): Float32Array<ArrayBuffer> {
    return this.channels[channel];
  }
}

class MockAudioContext {
  public readonly sampleRate: number;
  public currentTime = 0;
  public readonly destination = new MockAudioNode();
  public readonly createdConvolvers: MockConvolverNode[] = [];
  public readonly createdAnalysers: MockAnalyserNode[] = [];
  public readonly createdSources: MockBufferSourceNode[] = [];

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
  }

  public createGain(): MockGainNode {
    return new MockGainNode();
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    return new MockBiquadFilterNode();
  }

  public createDelay(_maxDelayTime = 1): MockDelayNode {
    return new MockDelayNode();
  }

  public createChannelSplitter(_numberOfOutputs = 2): MockAudioNode {
    return new MockAudioNode();
  }

  public createChannelMerger(_numberOfInputs = 2): MockAudioNode {
    return new MockAudioNode();
  }

  public createConvolver(): MockConvolverNode {
    const node = new MockConvolverNode();
    this.createdConvolvers.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    return new MockDynamicsCompressorNode();
  }

  public createAnalyser(): MockAnalyserNode {
    const node = new MockAnalyserNode();
    this.createdAnalysers.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.createdSources.push(node);
    return node;
  }

  public createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number
  ): MockAudioBuffer {
    return new MockAudioBuffer(numberOfChannels, length, sampleRate);
  }
}

// ---------------------------------------------------------------------------
// 16 组硬核测试用例定义
// ---------------------------------------------------------------------------

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [
  {
    name: '01. 关闭与 A/B 盲听旁路严格 100% 零相位染色直通校验',
    run: () => {
      const disabled = solveConcertAcousticParams(
        { enabled: false, venue: 'stadium', presence: 1, bassPunch: 1, crowdLevel: 1 },
        false
      );
      const bypassed = solveConcertAcousticParams(
        { enabled: true, venue: 'arena', presence: 0.9, bassPunch: 0.9, crowdLevel: 0.8 },
        true
      );

      for (const dsp of [disabled, bypassed]) {
        assertEqual(dsp.active, false, '非激活状态 active 必须为 false');
        assertEqual(dsp.bypassGain, 1, '旁路纯导线增益必须严格为 1');
        assertEqual(dsp.activeGain, 0, '激活支路门控增益必须严格为 0');
        assertEqual(dsp.pa.subWallDb, 0, '66Hz 音墙增益必须为 0 dB');
        assertEqual(dsp.pa.mudCutDb, 0, '265Hz 去闷增益必须为 0 dB');
        assertEqual(dsp.pa.hornPresenceDb, 0, '3150Hz 线阵号角增益必须为 0 dB');
        assertEqual(dsp.pa.airAbsorptionDb, 0, '9000Hz 空气吸声必须为 0 dB');
        assertEqual(dsp.pa.headroomLinear, 1, '预衰减线性增益必须严格为 1');
        assertEqual(dsp.slapback.mixGain, 0, '看台交叉回声混入必须为 0');
        assertEqual(dsp.reverb.wetGain, 0, '场馆卷积湿声必须为 0');
        assertEqual(dsp.crowd.enabled, false, '万人声浪必须关闭');
        assertEqual(dsp.crowd.level, 0, '万人声浪级别必须为 0');

        for (const hz of [30, 66, 265, 1000, 3150, 9000, 16000]) {
          assertEqual(
            computeConcertPaResponseDb(dsp, hz, 48000),
            0,
            `${hz}Hz 频响在直通态必须严格为 0 dB`
          );
        }
      }
    },
  },

  {
    name: '02. 第一级线阵 PA（40Hz/66Hz/265Hz/3150Hz/9000Hz）单调物理规律与防削波预衰减',
    run: () => {
      const bassLow = solveConcertAcousticParams({
        enabled: true,
        venue: 'arena',
        bassPunch: 0.1,
        presence: 0.5,
        seatDistance: 0.35,
      });
      const bassHigh = solveConcertAcousticParams({
        enabled: true,
        venue: 'arena',
        bassPunch: 0.95,
        presence: 0.5,
        seatDistance: 0.35,
      });

      assert(
        bassHigh.pa.subWallDb > bassLow.pa.subWallDb + 3.0,
        'bassPunch 提高时 66Hz 超低音音墙应显著单调增强'
      );
      assert(
        bassLow.pa.subWallDb >= 2.5 && bassHigh.pa.subWallDb <= 8.0,
        '66Hz 超低音音墙增益应落在物理标定区间 [+2.5, +8.0] dB'
      );
      assert(
        bassHigh.pa.headroomDb < bassLow.pa.headroomDb,
        '低音音墙越强，自动防削波内部预衰减应同步加深以保护动态余量'
      );
      assert(
        bassHigh.pa.mudCutDb <= -1.6 && bassHigh.pa.mudCutDb >= -3.2,
        '265Hz 去闷凹槽应位于 [-3.2, -1.6] dB'
      );

      // 解析频响实测：20Hz 次声波必须被 40Hz 高通显著滤除，66Hz 突出，265Hz 下凹，3150Hz 穿透
      const resp20 = computeConcertPaResponseDb(bassHigh, 20, 48000);
      const resp66 = computeConcertPaResponseDb(bassHigh, 66, 48000);
      const resp265 = computeConcertPaResponseDb(bassHigh, 265, 48000);
      const resp3150 = computeConcertPaResponseDb(bassHigh, 3150, 48000);
      assert(resp20 < -9, `20Hz 次声波应大幅衰减（实测 ${resp20.toFixed(2)} dB）`);
      assert(resp66 > 4.5, `66Hz 音墙应大幅隆起（实测 ${resp66.toFixed(2)} dB）`);
      assert(resp265 < -1.2, `265Hz 浑浊带应明显去闷（实测 ${resp265.toFixed(2)} dB）`);
      assert(resp3150 > 1.2, `3150Hz 人声穿透带应清晰抬升（实测 ${resp3150.toFixed(2)} dB）`);

      // ISO 9613-1 空气吸声与号角高频穿透随距离单调变化
      const vip = solveConcertAcousticParams({
        enabled: true,
        venue: 'stadium',
        seatDistance: 0,
      });
      const backStand = solveConcertAcousticParams({
        enabled: true,
        venue: 'stadium',
        seatDistance: 1,
      });
      assertEqual(vip.pa.airAbsorptionDb, 0, '前排 VIP（0）高频空气吸声应为 0 dB');
      assert(
        backStand.pa.airAbsorptionDb <= -3.0,
        '露天体育场山顶看台 9000Hz ISO 9613-1 空气吸声应显著加深'
      );
      assert(
        backStand.pa.hornPresenceDb < vip.pa.hornPresenceDb,
        '席位拉远时 3150Hz 线阵号角直达穿透感自然衰减'
      );
    },
  },

  {
    name: '03. 第二级 M/S 舞台展宽、145Hz 低频锁中、耳廓早到达与 0.56M+1.22S 发送矩阵',
    run: () => {
      const venues: ConcertVenueId[] = ['livehouse', 'arena', 'stadium'];
      const widths: number[] = [];

      for (const venue of venues) {
        const dsp = solveConcertAcousticParams({
          enabled: true,
          venue,
          presence: 0.65,
          seatDistance: 0.38,
        });
        widths.push(dsp.stage.sideWidth);
        assert(
          dsp.stage.sideWidth >= 1.45 && dsp.stage.sideWidth <= 1.88,
          `${venue} 侧声道展宽倍率应在 [1.45, 1.88] 区间`
        );
        assertEqual(dsp.stage.sideBassAnchorHz, 145, '低频锁中频率必须为 145Hz');
        const expectedAnchorDb = -(20 * Math.log10(dsp.stage.sideWidth) + 2.8);
        assertApprox(
          dsp.stage.sideBassAnchorDb,
          expectedAnchorDb,
          0.02,
          '145Hz 低架锁中应精确抵消侧声道展宽增益并额外收紧 2.8 dB'
        );
        assertApprox(dsp.stage.frontArrivalLeftSec, 0.0135, 1e-6, '左耳前置早到达应为 13.5ms');
        assertApprox(dsp.stage.frontArrivalRightSec, 0.01382, 1e-6, '右耳前置早到达应为 13.82ms');
        assertEqual(dsp.stage.venueSendMidGain, 0.56, '差异化场馆发送 Mid 系数必须为 0.56');
        assertEqual(dsp.stage.venueSendSideGain, 1.22, '差异化场馆发送 Side 系数必须为 1.22');
      }

      assert(
        widths[0] < widths[1] && widths[1] < widths[2],
        '舞台自然展宽宽度应满足 Livehouse < 万人体育馆 < 露天体育场'
      );
    },
  },

  {
    name: '04. 第三/四级 343m/s 看台交叉回声与听众席位多维空间透视插值',
    run: () => {
      assertEqual(CONCERT_SPEED_OF_SOUND_MPS, 343, '标准声速常量必须为 343 m/s');
      assertEqual(CONCERT_VENUES.length, 3, '必须完整定义三大场馆元信息');

      const seats = [0, 0.25, 0.5, 0.75, 1.0];
      let prevPreDelay = -1;
      let prevSlapL = -1;
      let prevDist = -1;
      let prevWet = -1;

      for (const d of seats) {
        const dsp = solveConcertAcousticParams({
          enabled: true,
          venue: 'arena',
          presence: 0.65,
          seatDistance: d,
        });
        assert(
          dsp.reverb.totalPreDelaySec > prevPreDelay,
          `席位距离 ${d} 增大时总预延迟应严格递增`
        );
        assert(
          dsp.slapback.delayLeftSec > prevSlapL,
          `席位距离 ${d} 增大时看台回声左路时延应严格递增`
        );
        assert(
          dsp.slapback.delayRightSec > dsp.slapback.delayLeftSec,
          '看台交叉回声左右时延必须保持物理非对称以避免梳状金属共振'
        );
        assert(
          dsp.slapback.feedback >= 0.15 && dsp.slapback.feedback <= 0.26,
          '看台交叉回声反馈必须在 [0.15, 0.26] 安全区间'
        );
        assert(
          dsp.perspective.stageDistanceMeters > prevDist,
          '估算舞台直达距离（米）应随席位递增'
        );
        assert(dsp.reverb.wetGain > prevWet, '后排混响湿声占比应随席位拉远自然提高');
        prevPreDelay = dsp.reverb.totalPreDelaySec;
        prevSlapL = dsp.slapback.delayLeftSec;
        prevDist = dsp.perspective.stageDistanceMeters;
        prevWet = dsp.reverb.wetGain;
      }

      assertEqual(formatConcertSeatLabel(0.05), '前排 VIP', '0.05 席位标签应为前排 VIP');
      assertEqual(formatConcertSeatLabel(0.45), '内场黄金位', '0.45 席位标签应为内场黄金位');
      assertEqual(formatConcertSeatLabel(0.95), '山顶看台', '0.95 席位标签应为山顶看台');
      assert(
        estimateConcertStageDistanceMeters('stadium', 1) >
          estimateConcertStageDistanceMeters('arena', 1) &&
          estimateConcertStageDistanceMeters('arena', 1) >
            estimateConcertStageDistanceMeters('livehouse', 1),
        '三大场馆最远席位物理声程应满足 体育场 > 体育馆 > Livehouse'
      );
    },
  },

  {
    name: '05. 三大场馆物理脉冲响应（IR）声学体检：零 NaN、零预延迟窗、去直流与安全峰值',
    run: () => {
      const venues: ConcertVenueId[] = ['livehouse', 'arena', 'stadium'];
      const durations: number[] = [];

      for (const venue of venues) {
        const ir = synthesizeConcertVenueImpulseSamples(venue, 48000);
        durations.push(ir.durationSec);
        assertFiniteArray(ir.left, `${venue}.left`);
        assertFiniteArray(ir.right, `${venue}.right`);
        assertEqual(ir.left.length, ir.right.length, `${venue} 左右脉冲长度必须相等`);
        assert(ir.peak > 0.01 && ir.peak <= 0.8501, `${venue} 脉冲峰值应在 (0.01, 0.85] 内`);

        // 严格零值预延迟窗验证
        const preSamples = Math.floor(ir.preDelaySec * ir.sampleRate);
        assert(preSamples > 500, `${venue} 预延迟采样点数应合理大于 500`);
        for (let i = 0; i < preSamples; i++) {
          assertEqual(ir.left[i], 0, `${venue} 左声道预延迟窗内必须严格为 0`);
          assertEqual(ir.right[i], 0, `${venue} 右声道预延迟窗内必须严格为 0`);
        }

        // 直流偏置消除验证
        let meanL = 0;
        let meanR = 0;
        for (let i = 0; i < ir.left.length; i++) {
          meanL += ir.left[i];
          meanR += ir.right[i];
        }
        meanL /= ir.left.length;
        meanR /= ir.right.length;
        assert(Math.abs(meanL) < 1e-4, `${venue} 左声道直流偏置应消除至 < 1e-4`);
        assert(Math.abs(meanR) < 1e-4, `${venue} 右声道直流偏置应消除至 < 1e-4`);
      }

      assert(
        durations[0] < durations[1] && durations[1] < durations[2],
        '混响衰减时长应严格满足 Livehouse < 万人体育馆 < 露天体育场'
      );
    },
  },

  {
    name: '06. 三大场馆 IR 跨采样率（44.1k ~ 192kHz）Parseval L2 能量恒定校准精度',
    run: () => {
      const sampleRates = [44100, 48000, 96000, 192000];
      const venues: ConcertVenueId[] = ['livehouse', 'arena', 'stadium'];

      for (const venue of venues) {
        const refIr = synthesizeConcertVenueImpulseSamples(venue, 48000);
        // 在 ConvolverNode.normalize = false 下，白噪等效输出能量与 L2 * sqrt(sr / 48000) 成正比
        const refEquivalentGain = refIr.measuredL2 * Math.sqrt(48000 / 48000);

        for (const sr of sampleRates) {
          const ir = synthesizeConcertVenueImpulseSamples(venue, sr);
          const equivalentGain = ir.measuredL2 * Math.sqrt(sr / 48000);
          const relErr = Math.abs(equivalentGain - refEquivalentGain) / refEquivalentGain;
          assert(
            relErr < 0.02,
            `${venue} @ ${sr}Hz Parseval 跨采样率等效卷积增益相对偏差应 < 2%（实测 ${(relErr * 100).toFixed(3)}%）`
          );
          const targetErr = Math.abs(ir.measuredL2 - ir.targetL2) / ir.targetL2;
          assert(
            targetErr < 0.02,
            `${venue} @ ${sr}Hz 实测 L2 与目标 L2 偏差应 < 2%`
          );
        }
      }
    },
  },

  {
    name: '07. 同步与时间分片异步场馆 IR 合成逐采样 100% 确定性一致校验',
    run: async () => {
      const syncIr = synthesizeConcertVenueImpulseSamples('arena', 48000, {
        seed: 0x12345678,
      });
      const asyncIr = await synthesizeConcertVenueImpulseAsync('arena', 48000, {
        seed: 0x12345678,
        sliceBudgetMs: 1.0,
        allowYield: true,
      });

      assertEqual(syncIr.left.length, asyncIr.left.length, '同步与异步 IR 长度必须一致');
      let maxDiff = 0;
      for (let i = 0; i < syncIr.left.length; i++) {
        const dL = Math.abs(syncIr.left[i] - asyncIr.left[i]);
        const dR = Math.abs(syncIr.right[i] - asyncIr.right[i]);
        if (dL > maxDiff) maxDiff = dL;
        if (dR > maxDiff) maxDiff = dR;
      }
      assert(maxDiff < 1e-7, `同步与异步 IR 最大采样偏差应 < 1e-7（实测 ${maxDiff}）`);
    },
  },

  {
    name: '08. 14 秒四共振峰万人现场声浪无缝循环、采样率封顶、峰值与双耳去相关校验',
    run: () => {
      // 传入 192kHz 高采样率时应自动封顶至 32kHz，避免主线程冗余算力开销
      const crowd = synthesizeStadiumCrowdSamples(192000);
      assertEqual(
        crowd.sampleRate,
        CONCERT_CROWD_MAX_SAMPLE_RATE,
        '声浪采样率应封顶至 32000Hz'
      );
      assertApprox(
        crowd.durationSec,
        CONCERT_CROWD_DURATION_SEC,
        0.02,
        '声浪循环时长应为 14 秒'
      );
      assertFiniteArray(crowd.left, 'crowd.left');
      assertFiniteArray(crowd.right, 'crowd.right');
      assert(crowd.peak > 0.2 && crowd.peak <= 0.7201, `声浪峰值应安全限制在 <= 0.72（实测 ${crowd.peak}）`);
      assertApprox(crowd.rms, 0.165, 0.03, '声浪立体声 RMS 应标定在 0.165 附近');
      assert(
        crowd.loopSeamDelta < 0.22,
        `14 秒循环首尾接缝跳变应足够平滑无咔哒声（实测 ${crowd.loopSeamDelta.toFixed(4)}）`
      );
      assert(
        Math.abs(crowd.stereoCorrelation) < 0.25,
        `双声道看台声浪应高度去相关（实测 |r|=${Math.abs(crowd.stereoCorrelation).toFixed(4)}）`
      );

      // 直流偏置检查
      let meanL = 0;
      let meanR = 0;
      for (let i = 0; i < crowd.left.length; i++) {
        meanL += crowd.left[i];
        meanR += crowd.right[i];
      }
      assert(Math.abs(meanL / crowd.left.length) < 1e-4, '声浪左声道直流偏置应消除');
      assert(Math.abs(meanR / crowd.right.length) < 1e-4, '声浪右声道直流偏置应消除');
    },
  },

  {
    name: '09. 万人现场声浪四共振峰频谱能量集中度（DFT）与同步/异步确定性一致校验',
    run: async () => {
      const syncCrowd = synthesizeStadiumCrowdSamples(24000, { seed: 0x2468ace0 });
      const asyncCrowd = await synthesizeStadiumCrowdSamplesAsync(24000, {
        seed: 0x2468ace0,
        sliceBudgetMs: 1.5,
        allowYield: true,
      });

      assertEqual(syncCrowd.left.length, asyncCrowd.left.length, '同步/异步声浪长度必须一致');
      let maxDiff = 0;
      for (let i = 0; i < syncCrowd.left.length; i += 17) {
        const d = Math.max(
          Math.abs(syncCrowd.left[i] - asyncCrowd.left[i]),
          Math.abs(syncCrowd.right[i] - asyncCrowd.right[i])
        );
        if (d > maxDiff) maxDiff = d;
      }
      assert(maxDiff < 1e-7, `同步与异步声浪最大采样偏差应 < 1e-7（实测 ${maxDiff}）`);

      // 验证四段人声共振峰（440 / 980 / 1850 / 2900 Hz）能量显著高于次低频（<90Hz）与超高频刺耳噪（>8500Hz）
      const formantPower = measureBandPowerDft(
        syncCrowd.left,
        syncCrowd.sampleRate,
        CONCERT_CROWD_FORMANT_HZ
      );
      const subBassPower = measureBandPowerDft(
        syncCrowd.left,
        syncCrowd.sampleRate,
        [40, 65, 85]
      );
      const fizzPower = measureBandPowerDft(
        syncCrowd.left,
        syncCrowd.sampleRate,
        [8500, 9800, 11000]
      );

      assert(
        formantPower > subBassPower * 8,
        '四共振峰人声主频带能量应远高于次低频杂波'
      );
      assert(
        formantPower > fizzPower * 8,
        '四共振峰人声主频带能量应远高于高频白噪嘶嘶声'
      );
    },
  },

  {
    name: '10. 音乐短时 RMS -> 万人声浪副歌沸腾包络曲线与非对称攻/释惯性校验',
    run: () => {
      // 禁用或 0% 强度时严格归零
      const off = computeReactiveCrowdGain({
        crowdLevel: 0.6,
        venue: 'stadium',
        musicRms: 0.4,
        active: false,
      });
      assertEqual(off.gain, 0, '非激活态声浪增益必须严格为 0');

      const zeroLevel = computeReactiveCrowdGain({
        crowdLevel: 0,
        venue: 'stadium',
        musicRms: 0.5,
        active: true,
      });
      assertEqual(zeroLevel.gain, 0, 'crowdLevel=0 时声浪增益必须严格为 0');

      // -40 dBFS 安静前奏 -> 0.78x；-6 dBFS 副歌高潮 -> 1.48x（体育馆） / 1.54x（体育场）
      const quietRms = Math.pow(10, -40 / 20);
      const chorusRms = Math.pow(10, -6 / 20);
      assertEqual(computeConcertMusicEnergyNorm(quietRms), 0, '-40dBFS 归一化能量应为 0');
      assertEqual(computeConcertMusicEnergyNorm(chorusRms), 1, '-6dBFS 归一化能量应饱和至 1');

      const arenaQuiet = computeReactiveCrowdGain({
        crowdLevel: 0.5,
        venue: 'arena',
        musicRms: quietRms,
        active: true,
      });
      const arenaChorus = computeReactiveCrowdGain({
        crowdLevel: 0.5,
        venue: 'arena',
        musicRms: chorusRms,
        active: true,
      });
      assertApprox(arenaQuiet.surgeMultiplier, 0.78, 1e-3, '安静前奏应压低至 0.78x');
      assertApprox(arenaChorus.surgeMultiplier, 1.48, 1e-3, '体育馆副歌高潮应沸腾至 1.48x');
      assert(
        arenaChorus.gain > arenaQuiet.gain * 1.85,
        '副歌高潮声浪线性增益应较安静前奏明显沸腾抬升'
      );

      // 非对称攻/释惯性校验：0 -> 1 上升速率必须显著快于 1 -> 0 回落速率
      const attacked = stepConcertCrowdEnvelope(0, 1, 0.25);
      const released = 1 - stepConcertCrowdEnvelope(1, 0, 0.25);
      assert(
        attacked > released * 1.8,
        `副歌沸腾上升幅度 (${attacked.toFixed(3)}) 应显著快于余温回落幅度 (${released.toFixed(3)})`
      );
    },
  },

  {
    name: '11. 离线渲染副歌万人声浪自动化曲线（安静前奏 -> 副歌高潮 -> 余韵归零）',
    run: () => {
      const sr = 16000;
      const totalSongSamples = sr * 4; // 4 秒测试音频：前 1.5s 极安静，后 2.5s 强副歌
      const left = new Float32Array(totalSongSamples);
      const right = new Float32Array(totalSongSamples);

      for (let i = 0; i < totalSongSamples; i++) {
        const amp = i < sr * 1.5 ? 0.005 : 0.45;
        const s = amp * Math.sin((2 * Math.PI * 220 * i) / sr);
        left[i] = s;
        right[i] = s;
      }

      const curve = computeOfflineCrowdAutomationCurve(
        [left, right],
        sr,
        { enabled: true, venue: 'stadium', crowdLevel: 0.5 },
        6.5,
        0.1
      );

      assert(curve.length >= 35, '应按 0.1s 步长生成连续自动化关键帧');
      const quietPoint = curve.find((p) => p.timeSec >= 1.2 && p.timeSec <= 1.4);
      const chorusPoint = curve.find((p) => p.timeSec >= 3.5 && p.timeSec <= 3.9);
      const tailEnd = curve[curve.length - 1];

      assert(quietPoint && chorusPoint, '关键时间点必须存在');
      assert(
        chorusPoint.gain > quietPoint.gain * 1.6,
        '离线自动化曲线应在副歌段显著抬升万人声浪增益'
      );
      assertEqual(tailEnd.gain, 0, '离线自动化曲线末尾余韵段必须归零防止截断爆音');
    },
  },

  {
    name: '12. 16-bit PCM WAV RIFF 头文件与开/关 TPDF 抖动采样往返精度校验',
    run: () => {
      const sr = 44100;
      const n = 2048;
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        left[i] = 0.85 * Math.sin((2 * Math.PI * 440 * i) / sr);
        right[i] = -0.65 * Math.cos((2 * Math.PI * 1000 * i) / sr);
      }

      // 无抖动精确往返
      const wavNoDither = encodePcmChannelsToWavBuffer([left, right], sr, {
        bitDepth: 16,
        dither: false,
      });
      const header = parseWavHeader(wavNoDither);
      assertEqual(header.audioFormat, 1, '16-bit PCM formatTag 必须为 1');
      assertEqual(header.bitsPerSample, 16, '位深必须为 16');
      assertEqual(header.numChannels, 2, '声道数必须为 2');
      assertEqual(header.sampleRate, sr, '采样率必须匹配');
      assertEqual(header.dataByteLength, n * 2 * 2, 'data 字节长度必须精确等于 frames*2*2');
      assertEqual(header.fileByteLength, 44 + n * 4, '总字节长度必须为 44 + data');

      const decodedNoDither = decodeWavBufferToChannels(wavNoDither);
      let maxErrNoDither = 0;
      for (let i = 0; i < n; i++) {
        maxErrNoDither = Math.max(
          maxErrNoDither,
          Math.abs(decodedNoDither.channels[0][i] - left[i]),
          Math.abs(decodedNoDither.channels[1][i] - right[i])
        );
      }
      assert(
        maxErrNoDither < 2e-5,
        `16-bit 无抖动最大往返误差应 < 2e-5（实测 ${maxErrNoDither}）`
      );

      // 开启 TPDF 抖动往返（最大偏差 <= 1.5 LSB ≈ 4.6e-5）
      const wavWithDither = encodePcmChannelsToWavBuffer([left, right], sr, {
        bitDepth: 16,
        dither: true,
      });
      const decodedWithDither = decodeWavBufferToChannels(wavWithDither);
      let maxErrDither = 0;
      for (let i = 0; i < n; i++) {
        maxErrDither = Math.max(
          maxErrDither,
          Math.abs(decodedWithDither.channels[0][i] - left[i]),
          Math.abs(decodedWithDither.channels[1][i] - right[i])
        );
      }
      assert(
        maxErrDither < 6.5e-5,
        `16-bit TPDF 抖动最大往返误差应 < 6.5e-5（实测 ${maxErrDither}）`
      );
    },
  },

  {
    name: '13. 24-bit PCM（默认录音室高保真）WAV 头文件、负值二补码边界与超高精度往返校验',
    run: () => {
      const sr = 48000;
      const samplesL = new Float32Array([
        0,
        1e-4,
        -1e-4,
        0.5,
        -0.5,
        0.985,
        -0.985,
        -0.00001,
      ]);
      const samplesR = new Float32Array([
        -0.98,
        0.98,
        -0.25,
        0.25,
        0,
        -0.75,
        0.75,
        0.123456,
      ]);

      // 默认选项即 24-bit PCM
      const wavBuf = encodePcmChannelsToWavBuffer([samplesL, samplesR], sr);
      const header = parseWavHeader(wavBuf);
      assertEqual(header.audioFormat, 1, '24-bit PCM formatTag 必须为 1');
      assertEqual(header.bitsPerSample, 24, '默认位深必须为 24-bit');
      assertEqual(header.blockAlign, 6, '立体声 24-bit blockAlign 必须为 6 字节');
      assertEqual(header.byteRate, sr * 6, 'byteRate 必须为 sampleRate * 6');
      assertEqual(
        header.dataByteLength,
        samplesL.length * 6,
        '24-bit data 字节长度必须为 frames * 6'
      );

      const decoded = decodeWavBufferToChannels(wavBuf);
      let maxErr = 0;
      for (let i = 0; i < samplesL.length; i++) {
        maxErr = Math.max(
          maxErr,
          Math.abs(decoded.channels[0][i] - samplesL[i]),
          Math.abs(decoded.channels[1][i] - samplesR[i])
        );
      }
      assert(
        maxErr < 5e-7,
        `24-bit PCM 往返误差（含 1 LSB TPDF 抖动）应 < 5e-7（实测 ${maxErr}）`
      );
      assertEqual(
        buildConcertWavFilename('稻香.flac', '万人体育馆', 24),
        '稻香_万人体育馆_24bit.wav',
        '导出文件名拼接应去除旧后缀并附带场馆与位深'
      );
    },
  },

  {
    name: '14. 32-bit IEEE Float WAV（formatTag = 3）头文件与零损浮点往返校验',
    run: () => {
      const sr = 96000;
      const left = new Float32Array([-1.25, -0.5, 0, 0.33333334, 1.15]);
      const right = new Float32Array([0.999999, -0.00012345, 0.5, -0.875, 0.0]);

      const wavBuf = encodePcmChannelsToWavBuffer([left, right], sr, {
        bitDepth: 32,
      });
      const header = parseWavHeader(wavBuf);
      assertEqual(header.audioFormat, 3, '32-bit IEEE Float formatTag 必须为 3');
      assertEqual(header.bitsPerSample, 32, '位深必须为 32');
      assertEqual(header.blockAlign, 8, '立体声 32-bit blockAlign 必须为 8 字节');

      const decoded = decodeWavBufferToChannels(wavBuf);
      for (let i = 0; i < left.length; i++) {
        assertApprox(
          decoded.channels[0][i],
          left[i],
          1e-6,
          `32-bit Float 左声道索引 ${i} 应零损往返（含超 0dBFS 浮点余量）`
        );
        assertApprox(
          decoded.channels[1][i],
          right[i],
          1e-6,
          `32-bit Float 右声道索引 ${i} 应零损往返`
        );
      }
    },
  },

  {
    name: '15. WAV 透明软拐点防削波保护（<=0.99 严格无损直通，>1.0 平滑收拢不爆音）',
    run: () => {
      for (const v of [-0.99, -0.5, 0, 0.5, 0.99]) {
        assertEqual(
          softLimitWavSample(v, 0.99),
          v,
          `低于软拐点阈值 0.99 的采样 ${v} 必须 100% 原样直通`
        );
      }

      const overPos = softLimitWavSample(2.5, 0.99);
      const overNeg = softLimitWavSample(-2.5, 0.99);
      assert(overPos > 0.99 && overPos < 1.0, `正过载应平滑限制在 (0.99, 1.0)，实测 ${overPos}`);
      assert(overNeg < -0.99 && overNeg > -1.0, `负过载应平滑限制在 (-1.0, -0.99)，实测 ${overNeg}`);
      assertEqual(softLimitWavSample(Number.NaN), 0, 'NaN 异常采样必须安全归零');

      // 端到端检验 24-bit 编码遇到 +6 dB 过载时绝不会产生整数环绕爆音
      const hotL = new Float32Array([2.2, -2.2]);
      const hotR = new Float32Array([1.8, -1.8]);
      const decoded = decodeWavBufferToChannels(
        encodePcmChannelsToWavBuffer([hotL, hotR], 48000, { bitDepth: 24 })
      );
      assert(decoded.channels[0][0] > 0.98 && decoded.channels[0][0] <= 1, '正过载编码后仍保持正极性安全峰值');
      assert(decoded.channels[0][1] < -0.98 && decoded.channels[0][1] >= -1, '负过载编码后仍保持负极性安全峰值');
    },
  },

  {
    name: '16. LiveConcertProcessor 完整 Web Audio 子图、零损旁路、换场馆 IR、遥测与 dispose 校验',
    run: async () => {
      const mockCtx = new MockAudioContext(48000);
      const processor = new LiveConcertProcessor(
        mockCtx as unknown as AudioContext,
        { ...CONCERT_MODE_DEFAULTS, enabled: false, venue: 'arena', crowdLevel: 0.4 },
        { reactivePollIntervalMs: 0 }
      );

      // 1. 初始关闭态遥测与 ConvolverNode.normalize = false 核对
      assertEqual(mockCtx.createdConvolvers.length, 1, '必须创建 1 个场馆物理卷积节点');
      assertEqual(
        mockCtx.createdConvolvers[0].normalize,
        false,
        'ConvolverNode.normalize 必须严格置为 false 以保持 Parseval L2 跨采样率恒定'
      );

      const tOff = processor.getRealtimeTelemetry();
      assertEqual(tOff.active, false, '初始关闭态 active 应为 false');
      assertEqual(tOff.params.bypassGain, 1, '初始关闭态旁路直通增益应为 1');
      assertEqual(tOff.crowdGain, 0, '初始关闭态声浪增益应为 0');

      // 2. 开启并预热体育馆 IR 与万人声浪，模拟播放态与副歌输入电平
      processor.setEnabled(true);
      await processor.prewarmVenue('arena');
      processor.setPlayingState(true);

      // 向输入分析器注入强副歌信号（-6 dBFS 附近）
      mockCtx.createdAnalysers[0].testSignalAmplitude = 0.65;
      const reactive = processor.updateCrowdEnvelope(0.35);
      assert(reactive.gain > 0.01, '播放态强副歌输入应驱动万人声浪产生正增益');
      assert(reactive.surgeMultiplier > 1.0, '副歌高潮激励倍率应大于 1.0');

      const tLive = processor.getRealtimeTelemetry();
      assertEqual(tLive.active, true, '开启态 active 应为 true');
      assert(tLive.inputDbfs > -12, `输入遥测 dBFS 应反映强副歌信号（实测 ${tLive.inputDbfs} dBFS）`);
      assert(mockCtx.createdConvolvers[0].buffer !== null, '开启并预热后卷积节点应已装载体育馆脉冲');

      // 3. A/B 盲听即时旁路
      processor.setBypassed(true);
      const tBypass = processor.getRealtimeTelemetry();
      assertEqual(tBypass.active, false, 'A/B 旁路时 active 必须立即切换为 false');
      assertEqual(tBypass.params.bypassGain, 1, 'A/B 旁路时纯导线增益必须为 1');
      assertEqual(tBypass.crowdGain, 0, 'A/B 旁路时万人声浪增益必须立即归零');

      // 4. 恢复并切换至露天体育场，确认更新场馆并保留 normalize = false
      processor.setBypassed(false);
      await processor.prewarmVenue('stadium');
      processor.setVenue('stadium', true);
      await new Promise((resolve) => setTimeout(resolve, 35));
      assertEqual(processor.getSettings().venue, 'stadium', '当前场馆应已切换为 stadium');
      assertEqual(
        mockCtx.createdConvolvers[0].normalize,
        false,
        '18ms 微淡出切换场馆脉冲后 normalize 仍须严格为 false'
      );

      // 5. 彻底销毁并验证防误用保护
      processor.dispose();
      let threwOnConnect = false;
      try {
        processor.connect(mockCtx.destination as unknown as AudioNode);
      } catch {
        threwOnConnect = true;
      }
      assert(threwOnConnect, 'dispose() 后再次调用 connect() 应抛出清晰中文异常');
    },
  },
];

// ---------------------------------------------------------------------------
// 执行全部测试套件并输出简体中文报告
// ---------------------------------------------------------------------------

async function runAllTests(): Promise<void> {
  const startedAt = Date.now();
  let passed = 0;
  let failed = 0;

  console.log('====================================================================');
  console.log('  演唱会现场声场引擎（LiveConcertEngine）自执行单元测试套件');
  console.log('====================================================================');

  for (const tc of tests) {
    const t0 = Date.now();
    try {
      await tc.run();
      passed += 1;
      console.log(`  [PASS] ${tc.name} (${Date.now() - t0}ms)`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  [FAIL] ${tc.name}`);
      console.error(`         -> ${msg}`);
    }
  }

  console.log('--------------------------------------------------------------------');
  console.log(
    `  总计 ${tests.length} 组测试：通过 ${passed} 组，失败 ${failed} 组，总耗时 ${Date.now() - startedAt}ms`
  );
  console.log('====================================================================');

  if (failed > 0) {
    throw new Error(`单元测试未通过：共 ${failed} 组失败。`);
  }
}

await runAllTests();
