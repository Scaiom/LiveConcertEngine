/**
 * 零依赖录音室级 WAV 编码与解析器
 *
 * 支持三大标准无损格式导出：
 * - `16-bit PCM`（标准 CD 音质，Format Tag = 1）
 * - `24-bit PCM`（默认推荐：录音室高保真母带格式，Format Tag = 1，动态范围 144 dB）
 * - `32-bit IEEE Float`（浮点零损交换格式，Format Tag = 3）
 *
 * 内置音频工程级保护机制：
 * 1. 透明软拐点防削波保护（仅对 `|x| > 0.99` 的瞬态过载平滑收拢至 `0.9999`，`|x| <= 0.99` 严格无损直通）；
 * 2. TPDF 三角分布微抖动（Triangular Probability Density Function Dither），有效消除 16/24-bit 弱音混响尾部的谐波量化失真。
 */

/** 支持的 WAV 位深格式 */
export type WavBitDepth = 16 | 24 | 32;

/** 超过满刻度（0 dBFS）时的防削波策略 */
export type WavClippingMode = 'soft-limit' | 'hard-clip' | 'none';

/** WAV 编码可选参数 */
export interface WavExportOptions {
  /** 位深格式：16 = 16-bit PCM，24 = 24-bit PCM（默认推荐），32 = 32-bit IEEE Float */
  bitDepth?: WavBitDepth;
  /**
   * 是否对定点 PCM（16-bit / 24-bit）施加 1 LSB 峰峰值 TPDF 三角分布抖动。
   * 默认：16/24-bit 为 `true`，32-bit Float 为 `false`。
   */
  dither?: boolean;
  /**
   * 防削波策略：
   * - `'soft-limit'`：透明软拐点限幅（默认用于 16/24-bit PCM，`|x| <= 0.99` 严格直通）
   * - `'hard-clip'`：硬钳位至 `[-1, 1]`
   * - `'none'`：不做削波处理（默认用于 32-bit IEEE Float，保留超 0 dBFS 浮点动态余量）
   */
  clippingMode?: WavClippingMode;
  /** 软拐点限幅起始阈值（默认 0.99，约 -0.087 dBFS） */
  softLimitKnee?: number;
  /** TPDF 抖动确定性随机种子（默认 0x6d2b79f5，便于回归测试复现） */
  ditherSeed?: number;
}

/** RIFF/WAVE 文件头解析结果 */
export interface WavHeaderInfo {
  /** 文件总字节数 */
  fileByteLength: number;
  /** 音频格式标签（1 = PCM 整数，3 = IEEE Float 浮点） */
  audioFormat: number;
  /** 声道数（1 = 单声道，2 = 立体声） */
  numChannels: number;
  /** 采样率（Hz） */
  sampleRate: number;
  /** 每秒字节率 */
  byteRate: number;
  /** 每采样帧字节对齐数 */
  blockAlign: number;
  /** 每采样位深（16 / 24 / 32） */
  bitsPerSample: WavBitDepth;
  /** `data` 区块在文件中的起始字节偏移 */
  dataOffset: number;
  /** `data` 区块有效载荷总字节数 */
  dataByteLength: number;
  /** 总采样帧数 */
  frameCount: number;
  /** 音频时长（秒） */
  durationSec: number;
}

/** 从 WAV `ArrayBuffer` 解码出的浮点多声道数据 */
export interface DecodedWavData {
  header: WavHeaderInfo;
  channels: Float32Array<ArrayBuffer>[];
}

/**
 * 透明软拐点防削波保护函数。
 *
 * - 当 `|sample| <= knee`（默认 `0.99`）时严格返回原值（100% 零失真直通）；
 * - 当 `|sample| > knee` 时，利用平滑双曲正切渐近曲线将瞬态过载安全压缩至 `(knee, 0.9999)`，
 *   彻底避免定点 PCM 溢出反转导致的刺耳爆音。
 */
export function softLimitWavSample(sample: number, knee = 0.99): number {
  if (!Number.isFinite(sample)) return 0;
  const safeKnee = Math.max(0.5, Math.min(0.998, knee));
  const abs = Math.abs(sample);
  if (abs <= safeKnee) return sample;
  const ceiling = 0.9999;
  const headroom = ceiling - safeKnee;
  const excess = abs - safeKnee;
  const compressed = safeKnee + headroom * Math.tanh(excess / headroom);
  return sample >= 0 ? compressed : -compressed;
}

/** 轻量 32 位 XorShift，用于生成零偏置 TPDF 三角抖动 */
function nextXorShiftUnit(stateRef: { s: number }): number {
  let x = stateRef.s;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  stateRef.s = x;
  return (x >>> 0) / 4294967296;
}

/** 写入 4 字节 ASCII 标识（如 RIFF / WAVE / fmt  / data） */
function writeAscii4(view: DataView, offset: number, text: string): void {
  view.setUint8(offset, text.charCodeAt(0) & 0xff);
  view.setUint8(offset + 1, text.charCodeAt(1) & 0xff);
  view.setUint8(offset + 2, text.charCodeAt(2) & 0xff);
  view.setUint8(offset + 3, text.charCodeAt(3) & 0xff);
}

/** 读取 4 字节 ASCII 标识 */
function readAscii4(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

/**
 * 将多声道浮点 PCM 数组编码为标准 RIFF/WAVE `ArrayBuffer`。
 * 完全不依赖浏览器 DOM API，可在浏览器、Electron、Tauri 与 Node.js 中直接调用。
 *
 * @param channels 按声道排列的 `Float32Array` 数组（单声道长度 1，立体声长度 2）
 * @param sampleRate 采样率（Hz，如 44100 / 48000 / 96000）
 * @param options 编码位深、抖动与防削波选项（默认 24-bit PCM）
 */
export function encodePcmChannelsToWavBuffer(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: WavExportOptions = {}
): ArrayBuffer {
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error('encodePcmChannelsToWavBuffer 需要至少 1 个音频声道数组。');
  }
  const safeSampleRate = Math.round(sampleRate);
  if (!Number.isFinite(safeSampleRate) || safeSampleRate <= 0) {
    throw new Error(`无效的 WAV 采样率：${sampleRate}`);
  }

  const bitDepth: WavBitDepth = options.bitDepth ?? 24;
  if (bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) {
    throw new Error(`不支持的 WAV 位深：${String(bitDepth)}（仅支持 16 / 24 / 32）。`);
  }

  const numChannels = channels.length;
  const frameCount = channels[0].length;
  for (let ch = 1; ch < numChannels; ch++) {
    if (channels[ch].length !== frameCount) {
      throw new Error('所有声道数组长度必须一致才能交错编码为 WAV。');
    }
  }

  const isFloat = bitDepth === 32;
  const audioFormat = isFloat ? 3 : 1;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = safeSampleRate * blockAlign;
  const dataByteLength = frameCount * blockAlign;
  const headerByteLength = 44;
  const totalByteLength = headerByteLength + dataByteLength;

  const buffer = new ArrayBuffer(totalByteLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // RIFF 主头
  writeAscii4(view, 0, 'RIFF');
  view.setUint32(4, totalByteLength - 8, true);
  writeAscii4(view, 8, 'WAVE');

  // fmt 子块（标准 16 字节）
  writeAscii4(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeSampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data 子块头
  writeAscii4(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  const clippingMode: WavClippingMode =
    options.clippingMode ?? (isFloat ? 'none' : 'soft-limit');
  const softKnee = options.softLimitKnee ?? 0.99;
  const useDither = options.dither ?? !isFloat;
  const rng = { s: (options.ditherSeed ?? 0x6d2b79f5) | 1 };

  const shapeSample = (raw: number): number => {
    const clean = Number.isFinite(raw) ? raw : 0;
    if (clippingMode === 'soft-limit') {
      return softLimitWavSample(clean, softKnee);
    }
    if (clippingMode === 'hard-clip') {
      return Math.max(-1, Math.min(1, clean));
    }
    return clean;
  };

  let offset = headerByteLength;

  if (bitDepth === 16) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const s = shapeSample(channels[ch][i]);
        let scaled = s * 32767;
        if (useDither) {
          // 1 LSB 峰峰值 TPDF 三角抖动：两路独立均匀噪声相减，零均值无偏置
          scaled += nextXorShiftUnit(rng) - nextXorShiftUnit(rng);
        }
        const int16 = Math.max(-32768, Math.min(32767, Math.round(scaled)));
        view.setInt16(offset, int16, true);
        offset += 2;
      }
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const s = shapeSample(channels[ch][i]);
        let scaled = s * 8388607;
        if (useDither) {
          scaled += nextXorShiftUnit(rng) - nextXorShiftUnit(rng);
        }
        const int24 = Math.max(-8388608, Math.min(8388607, Math.round(scaled)));
        // 有符号 24 位小端二补码字节打包
        const u24 = int24 < 0 ? int24 + 0x1000000 : int24;
        bytes[offset] = u24 & 0xff;
        bytes[offset + 1] = (u24 >>> 8) & 0xff;
        bytes[offset + 2] = (u24 >>> 16) & 0xff;
        offset += 3;
      }
    }
  } else {
    // 32-bit IEEE 754 小端浮点
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const s = shapeSample(channels[ch][i]);
        view.setFloat32(offset, s, true);
        offset += 4;
      }
    }
  }

  return buffer;
}

/**
 * 将浏览器 Web Audio `AudioBuffer` 编码为标准 RIFF/WAVE `ArrayBuffer`（默认 24-bit 高保真立体声）。
 */
export function encodeAudioBufferToWavBuffer(
  audioBuffer: AudioBuffer,
  options: WavExportOptions = {}
): ArrayBuffer {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }
  return encodePcmChannelsToWavBuffer(
    channels,
    audioBuffer.sampleRate,
    options
  );
}

/**
 * 将浏览器 Web Audio `AudioBuffer` 编码为可直接触发下载或 `URL.createObjectURL` 播放的 `Blob`（`audio/wav`）。
 */
export function encodeAudioBufferToWavBlob(
  audioBuffer: AudioBuffer,
  options: WavExportOptions = {}
): Blob {
  const wavArrayBuffer = encodeAudioBufferToWavBuffer(audioBuffer, options);
  return new Blob([wavArrayBuffer], { type: 'audio/wav' });
}

/**
 * 解析标准 RIFF/WAVE `ArrayBuffer` 头文件信息（支持跳查非标准扩展子块定位 `fmt ` 与 `data`）。
 */
export function parseWavHeader(buffer: ArrayBuffer): WavHeaderInfo {
  if (buffer.byteLength < 44) {
    throw new Error('WAV 数据长度不足 44 字节，不是合法的 RIFF/WAVE 文件。');
  }
  const view = new DataView(buffer);
  if (readAscii4(view, 0) !== 'RIFF' || readAscii4(view, 8) !== 'WAVE') {
    throw new Error('WAV 文件魔数校验失败（缺少 RIFF/WAVE 标识）。');
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let foundFmt = false;

  let dataOffset = -1;
  let dataByteLength = 0;

  let cursor = 12;
  while (cursor + 8 <= buffer.byteLength) {
    const chunkId = readAscii4(view, cursor);
    const chunkSize = view.getUint32(cursor + 4, true);
    const chunkDataStart = cursor + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16) {
      audioFormat = view.getUint16(chunkDataStart, true);
      numChannels = view.getUint16(chunkDataStart + 2, true);
      sampleRate = view.getUint32(chunkDataStart + 4, true);
      byteRate = view.getUint32(chunkDataStart + 8, true);
      blockAlign = view.getUint16(chunkDataStart + 12, true);
      bitsPerSample = view.getUint16(chunkDataStart + 14, true);
      foundFmt = true;
    } else if (chunkId === 'data') {
      dataOffset = chunkDataStart;
      dataByteLength = Math.min(chunkSize, buffer.byteLength - chunkDataStart);
      break;
    }

    // RIFF 块长度按偶数字节对齐
    cursor = chunkDataStart + chunkSize + (chunkSize & 1);
  }

  if (!foundFmt || dataOffset < 0) {
    throw new Error('WAV 文件缺少必需的 fmt 或 data 子块。');
  }
  if (bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) {
    throw new Error(`暂不支持解析 ${bitsPerSample}-bit WAV 文件。`);
  }

  const frameCount = blockAlign > 0 ? Math.floor(dataByteLength / blockAlign) : 0;
  return {
    fileByteLength: buffer.byteLength,
    audioFormat,
    numChannels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    dataOffset,
    dataByteLength,
    frameCount,
    durationSec: sampleRate > 0 ? frameCount / sampleRate : 0,
  };
}

/**
 * 将 16-bit PCM、24-bit PCM 或 32-bit IEEE Float WAV `ArrayBuffer` 解码为多声道浮点数组。
 */
export function decodeWavBufferToChannels(buffer: ArrayBuffer): DecodedWavData {
  const header = parseWavHeader(buffer);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const channels: Float32Array<ArrayBuffer>[] = [];

  for (let ch = 0; ch < header.numChannels; ch++) {
    channels.push(new Float32Array(new ArrayBuffer(header.frameCount * 4)));
  }

  let offset = header.dataOffset;

  if (header.audioFormat === 1 && header.bitsPerSample === 16) {
    for (let i = 0; i < header.frameCount; i++) {
      for (let ch = 0; ch < header.numChannels; ch++) {
        const int16 = view.getInt16(offset, true);
        channels[ch][i] = Math.max(-1, Math.min(1, int16 / 32767));
        offset += 2;
      }
    }
  } else if (header.audioFormat === 1 && header.bitsPerSample === 24) {
    for (let i = 0; i < header.frameCount; i++) {
      for (let ch = 0; ch < header.numChannels; ch++) {
        let u24 =
          bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
        if (u24 & 0x800000) u24 -= 0x1000000;
        channels[ch][i] = Math.max(-1, Math.min(1, u24 / 8388607));
        offset += 3;
      }
    }
  } else if (header.audioFormat === 3 && header.bitsPerSample === 32) {
    for (let i = 0; i < header.frameCount; i++) {
      for (let ch = 0; ch < header.numChannels; ch++) {
        channels[ch][i] = view.getFloat32(offset, true);
        offset += 4;
      }
    }
  } else {
    throw new Error(
      `不支持的 WAV 编码组合：format=${header.audioFormat}, bits=${header.bitsPerSample}`
    );
  }

  return { header, channels };
}

/** `buildConcertWavFilename` 可选扩展元信息（风格与座位分区标签） */
export interface ConcertWavFilenameExtra {
  /** 可选现场听感风格标签（如 `'imax-film'` / `'fancam-live'` / `'IMAX 电影'`） */
  profileLabel?: string;
  /** 可选 2D 座位分区名或代号（如 `'121'` / `'528 高空'` / `'VIP 前排'`） */
  seatLabel?: string;
}

/** 生成带有场馆标签、可选风格/座位标签与位深的规范导出文件名（100% 向下兼容 v1 三参数调用） */
export function buildConcertWavFilename(
  baseName: string,
  venueLabel: string,
  bitDepth: WavBitDepth = 24,
  extra?: ConcertWavFilenameExtra
): string {
  const sanitizePart = (text: string): string =>
    text.replace(/[\\/:*?"<>|]+/g, '').trim();

  const sanitizedBase =
    baseName
      .replace(/\.[^/.]+$/, '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim() || '演唱会现场版';
  const parts = [sanitizedBase];

  const sanitizedVenue = sanitizePart(venueLabel);
  if (sanitizedVenue) {
    parts.push(sanitizedVenue);
  }
  if (extra?.profileLabel) {
    const sanitizedProfile = sanitizePart(extra.profileLabel);
    if (sanitizedProfile) {
      parts.push(sanitizedProfile);
    }
  }
  if (extra?.seatLabel) {
    const sanitizedSeat = sanitizePart(extra.seatLabel);
    if (sanitizedSeat) {
      parts.push(sanitizedSeat);
    }
  }

  const suffix = bitDepth === 32 ? '32bit-float' : `${bitDepth}bit`;
  parts.push(suffix);
  return `${parts.join('_')}.wav`;
}
