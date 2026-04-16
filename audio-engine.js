/**
 * audio-engine.js — Web Audio API による実験音響生成エンジン
 *
 * 5つのレイヤーを持つ:
 *   1. Sine Layer     — 純音サイン波（干渉・ビート・うねり）
 *   2. Click Layer    — 短い矩形パルス / クリック
 *   3. Noise Layer    — ホワイトノイズ / フィルタードノイズ / バーストノイズ
 *   4. Glitch Layer   — 無音化・間引き・急停止
 *   5. Structure      — state-machine.js と連携した時間構造
 *
 * iPhone Safari の制約:
 *   - AudioContext はユーザー操作後に生成・resume する
 *   - スリープ復帰時に context.resume() を試みる
 */

import { seedManager } from './seed.js';

// ============================================================
// 定数
// ============================================================
const MAX_SINE_VOICES = 6;       // 同時サイン波数
const CLICK_BUFFER_SIZE = 128;   // クリックバッファサンプル数
const NOISE_BUFFER_SIZE = 4096;  // ノイズバッファサンプル数
const SAFE_MAX_GAIN = 0.7;       // リミッター閾値
const ANALYSIS_FFT_SIZE = 256;   // アナライザ FFT サイズ

// 素数列（周波数変化に使用）
const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71];

// ============================================================
// AudioEngine クラス
// ============================================================
class AudioEngine {
  constructor() {
    this.ctx = null;               // AudioContext
    this.masterGain = null;        // マスターゲインノード
    this.limiter = null;           // 安全リミッター（DynamicsCompressor）
    this.analyser = null;          // アナライザ（ビジュアライザ用）
    this.isRunning = false;
    this.masterVolume = 0.15;      // 初期音量（低め）

    // UI パラメータ（0-1 の範囲）
    this.densityParam = 0.5;
    this.brightnessParam = 0.5;
    this.noiseAmountParam = 0.3;
    this.glitchAmountParam = 0.2;

    // レイヤーノード
    this._sineVoices = [];         // サイン波オシレータ配列
    this._sineGains = [];          // サイン波ゲイン配列
    this._clickGain = null;
    this._noiseSource = null;
    this._noiseGain = null;
    this._noiseFilter = null;
    this._noiseBuffer = null;

    // スケジューラ
    this._schedulerTimer = null;
    this._nextClickTime = 0;
    this._scheduleAhead = 0.1;     // 先読みスケジュール時間

    // 状態機械パラメータ（外部から注入）
    this.stateParams = null;

    // グリッチ用ミュートノード
    this._glitchGain = null;
    this._isGlitching = false;

    // スケジューラ用の内部時計
    this._elapsed = 0;

    // サイン波パラメータ更新用タイマー
    this._sineUpdateInterval = null;
  }

  // ==========================================================
  // 初期化 — ユーザー操作後に呼ばれる
  // ==========================================================
  async init() {
    try {
      // AudioContext 生成（Safari 対応）
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ sampleRate: 44100 });

      // Safari ではユーザージェスチャ内で resume が必要
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      this._buildGraph();
      this._createNoiseBuffer();
      this._createSineVoices();

      return true;
    } catch (e) {
      console.error('[AudioEngine] init failed:', e);
      throw e;
    }
  }

  // ==========================================================
  // オーディオグラフ構築
  // ==========================================================
  _buildGraph() {
    const ctx = this.ctx;

    // --- リミッター（安全保護） ---
    // DynamicsCompressor を安全弁として使う
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;    // dB
    this.limiter.knee.value = 3;
    this.limiter.ratio.value = 20;        // 高い比率で実質リミッター
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.05;
    this.limiter.connect(ctx.destination);

    // --- マスターゲイン ---
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;
    this.masterGain.connect(this.limiter);

    // --- グリッチ用ゲート ---
    this._glitchGain = ctx.createGain();
    this._glitchGain.gain.value = 1.0;
    this._glitchGain.connect(this.masterGain);

    // --- アナライザ ---
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = ANALYSIS_FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.3;
    this._glitchGain.connect(this.analyser);

    // --- クリック用ゲイン ---
    this._clickGain = ctx.createGain();
    this._clickGain.gain.value = 0.3;
    this._clickGain.connect(this._glitchGain);

    // --- ノイズ用フィルター＋ゲイン ---
    this._noiseFilter = ctx.createBiquadFilter();
    this._noiseFilter.type = 'bandpass';
    this._noiseFilter.frequency.value = 4000;
    this._noiseFilter.Q.value = 1.0;

    this._noiseGain = ctx.createGain();
    this._noiseGain.gain.value = 0;
    this._noiseFilter.connect(this._noiseGain);
    this._noiseGain.connect(this._glitchGain);
  }

  // ==========================================================
  // ノイズバッファ生成（ホワイトノイズ）
  // ==========================================================
  _createNoiseBuffer() {
    const ctx = this.ctx;
    this._noiseBuffer = ctx.createBuffer(1, NOISE_BUFFER_SIZE, ctx.sampleRate);
    const data = this._noiseBuffer.getChannelData(0);
    // seedManager を使って再現可能なノイズを生成
    for (let i = 0; i < NOISE_BUFFER_SIZE; i++) {
      data[i] = seedManager.next() * 2 - 1;
    }
  }

  // ==========================================================
  // サイン波ボイス生成
  // ==========================================================
  _createSineVoices() {
    const ctx = this.ctx;

    for (let i = 0; i < MAX_SINE_VOICES; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      // 初期周波数: 素数比率ベース
      const baseFreq = 100 + PRIMES[i % PRIMES.length] * 10;
      osc.frequency.value = baseFreq;

      const gain = ctx.createGain();
      gain.gain.value = 0; // 初期はミュート
      osc.connect(gain);
      gain.connect(this._glitchGain);
      osc.start();

      this._sineVoices.push(osc);
      this._sineGains.push(gain);
    }
  }

  // ==========================================================
  // 再生開始
  // ==========================================================
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._elapsed = 0;
    this._nextClickTime = this.ctx.currentTime;

    // ノイズソース開始
    this._startNoise();

    // スケジューラ開始（クリック・グリッチ・サイン波更新）
    this._startScheduler();

    // サイン波パラメータ定期更新
    this._sineUpdateInterval = setInterval(() => this._updateSineVoices(), 250);
  }

  // ==========================================================
  // 再生停止
  // ==========================================================
  stop() {
    if (!this.isRunning) return;
    this.isRunning = false;

    // スケジューラ停止
    if (this._schedulerTimer) {
      clearInterval(this._schedulerTimer);
      this._schedulerTimer = null;
    }

    // サイン波更新停止
    if (this._sineUpdateInterval) {
      clearInterval(this._sineUpdateInterval);
      this._sineUpdateInterval = null;
    }

    // ノイズ停止
    this._stopNoise();

    // サイン波をフェードアウト
    const now = this.ctx.currentTime;
    for (const gain of this._sineGains) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, 0.05);
    }

    // グリッチゲートをリセット
    this._glitchGain.gain.cancelScheduledValues(now);
    this._glitchGain.gain.setTargetAtTime(1.0, now, 0.01);
  }

  // ==========================================================
  // ノイズソース管理
  // ==========================================================
  _startNoise() {
    if (this._noiseSource) {
      try { this._noiseSource.stop(); } catch (e) { /* ignore */ }
    }
    this._noiseSource = this.ctx.createBufferSource();
    this._noiseSource.buffer = this._noiseBuffer;
    this._noiseSource.loop = true;
    this._noiseSource.connect(this._noiseFilter);
    this._noiseSource.start();
  }

  _stopNoise() {
    if (this._noiseSource) {
      try { this._noiseSource.stop(); } catch (e) { /* ignore */ }
      this._noiseSource = null;
    }
    if (this._noiseGain) {
      this._noiseGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    }
  }

  // ==========================================================
  // マスター音量設定
  // ==========================================================
  setMasterVolume(value) {
    this.masterVolume = Math.max(0, Math.min(1, value));
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.masterVolume, this.ctx.currentTime, 0.02
      );
    }
  }

  // ==========================================================
  // メインスケジューラ — 約 60fps で先読みスケジュール
  // ==========================================================
  _startScheduler() {
    const INTERVAL_MS = 25; // 25ms 間隔

    this._schedulerTimer = setInterval(() => {
      if (!this.isRunning || !this.stateParams) return;

      const now = this.ctx.currentTime;
      const params = this.stateParams;
      this._elapsed += INTERVAL_MS / 1000;

      // --- ノイズレイヤー更新 ---
      this._updateNoise(params, now);

      // --- クリックレイヤースケジューリング ---
      this._scheduleClicks(params, now);

      // --- グリッチレイヤー ---
      this._processGlitch(params, now);

    }, INTERVAL_MS);
  }

  // ==========================================================
  // サイン波ボイスの更新
  // 素数・二進数・フィボナッチなどのパターンで周波数を変化させる
  // ==========================================================
  _updateSineVoices() {
    if (!this.isRunning || !this.stateParams) return;

    const params = this.stateParams;
    const now = this.ctx.currentTime;
    const density = params.density * this.densityParam;
    const brightness = this.brightnessParam;

    // アクティブにするボイス数は density に応じて変化
    const activeCount = Math.max(1, Math.floor(density * MAX_SINE_VOICES));

    for (let i = 0; i < MAX_SINE_VOICES; i++) {
      const osc = this._sineVoices[i];
      const gain = this._sineGains[i];

      if (i < activeCount && !seedManager.chance(params.silenceProb)) {
        // 周波数の決定: 時間と素数に基づくパターン
        const freqRange = params.freqMax - params.freqMin;
        const brightnessRange = freqRange * brightness;

        // 素数比率ベースの周波数
        const primeRatio = PRIMES[i] / PRIMES[0];
        // 時間変化: ゆっくりとしたサイン波変調
        const timeMod = Math.sin(this._elapsed * 0.1 * PRIMES[i % 5]);
        // 二進数パターン: elapsed を整数化してビットを参照
        const bitPattern = (Math.floor(this._elapsed * 2) >> i) & 1;

        let freq = params.freqMin + brightnessRange * (primeRatio % 1.0);
        // 微小な周波数差でビート / うねりを発生
        freq += timeMod * (2 + i * 0.7);
        // ビットパターンによる離散的変化
        freq += bitPattern * PRIMES[(i + 3) % PRIMES.length] * 2;

        // 周波数を安全範囲にクランプ (20Hz - 18000Hz)
        freq = Math.max(20, Math.min(18000, freq));

        // 高周波は音量を下げる（安全対策）
        let voiceGain = 0.08 / activeCount;
        if (freq > 10000) {
          voiceGain *= 0.3; // 高周波は減衰
        } else if (freq > 6000) {
          voiceGain *= 0.6;
        }

        // スムースに周波数変更
        osc.frequency.setTargetAtTime(freq, now, 0.3);
        gain.gain.setTargetAtTime(voiceGain * density, now, 0.1);
      } else {
        // 無音
        gain.gain.setTargetAtTime(0, now, 0.05);
      }
    }
  }

  // ==========================================================
  // ノイズレイヤー更新
  // ==========================================================
  _updateNoise(params, now) {
    const amount = params.noiseAmount * this.noiseAmountParam;

    // ノイズゲイン
    this._noiseGain.gain.setTargetAtTime(
      amount * 0.15, // 控えめに
      now, 0.05
    );

    // フィルター周波数を brightness に応じて変化
    const filterFreq = 200 + this.brightnessParam * 12000;
    this._noiseFilter.frequency.setTargetAtTime(filterFreq, now, 0.1);

    // Q値をランダムに微変動（硬い質感）
    if (seedManager.chance(0.1)) {
      const q = 0.5 + seedManager.next() * 4;
      this._noiseFilter.Q.setTargetAtTime(q, now, 0.2);
    }

    // バーストノイズ: 一定確率で短時間のノイズ増大
    if (seedManager.chance(params.density * 0.05)) {
      const burstGain = amount * 0.3;
      this._noiseGain.gain.setValueAtTime(burstGain, now);
      this._noiseGain.gain.setTargetAtTime(amount * 0.15, now + 0.02, 0.01);
    }
  }

  // ==========================================================
  // クリックレイヤースケジューリング
  // 整数列・乱数シード・二進列による時系列変化
  // ==========================================================
  _scheduleClicks(params, now) {
    const clickRate = params.clickRate * this.densityParam;
    if (clickRate < 0.01) return;

    // 次のクリック時刻まで先読みスケジュール
    while (this._nextClickTime < now + this._scheduleAhead) {
      if (seedManager.chance(clickRate * 0.7)) {
        this._fireClick(this._nextClickTime, params);
      }

      // クリック間隔: 密度に応じて変化
      // 二進数パターンで間隔にアクセントをつける
      const baseInterval = 0.02 + (1 - clickRate) * 0.3;
      const stepInt = Math.floor(this._nextClickTime * 10);
      const binaryMod = ((stepInt >> 2) & 3) / 4; // 0, 0.25, 0.5, 0.75
      const interval = baseInterval * (0.5 + binaryMod);

      this._nextClickTime += Math.max(0.005, interval);
    }
  }

  /**
   * 単一クリック音をスケジュールする
   * @param {number} time - 再生時刻
   * @param {object} params - 状態パラメータ
   */
  _fireClick(time, params) {
    const ctx = this.ctx;

    // 極短の矩形パルスをバッファで生成
    const duration = 0.001 + seedManager.next() * 0.003; // 1-4ms
    const sampleCount = Math.ceil(duration * ctx.sampleRate);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // パルス波形: 矩形 or 三角
    const shape = seedManager.chance(0.7) ? 'rect' : 'tri';
    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      if (shape === 'rect') {
        data[i] = t < 0.5 ? 1.0 : -1.0;
      } else {
        data[i] = 1.0 - 2.0 * t;
      }
      // エンベロープ: 急速な立ち上がりとなめらかな減衰
      const env = Math.exp(-t * 8);
      data[i] *= env;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    // クリック音量: 状態密度に応じる
    const clickVol = ctx.createGain();
    clickVol.gain.value = 0.15 * params.density;
    source.connect(clickVol);
    clickVol.connect(this._clickGain);

    source.start(time);
  }

  // ==========================================================
  // グリッチレイヤー処理
  // 無音化・間引き・急停止・極短の再開
  // ==========================================================
  _processGlitch(params, now) {
    const glitchProb = params.glitchProb * this.glitchAmountParam;

    if (glitchProb < 0.01) {
      // グリッチなし — ゲートを開く
      if (this._isGlitching) {
        this._glitchGain.gain.setTargetAtTime(1.0, now, 0.005);
        this._isGlitching = false;
      }
      return;
    }

    if (seedManager.chance(glitchProb * 0.3)) {
      // グリッチイベント発生
      const glitchType = seedManager.intRange(0, 3);

      switch (glitchType) {
        case 0:
          // 瞬間ミュート (10-50ms)
          this._glitchGain.gain.setValueAtTime(0, now);
          this._glitchGain.gain.setValueAtTime(1.0, now + 0.01 + seedManager.next() * 0.04);
          break;
        case 1:
          // 高速断続 (バッファエラー風)
          for (let t = 0; t < 0.05; t += 0.005) {
            const val = seedManager.chance(0.5) ? 0 : 1;
            this._glitchGain.gain.setValueAtTime(val, now + t);
          }
          this._glitchGain.gain.setValueAtTime(1.0, now + 0.06);
          break;
        case 2:
          // ゲイン急減→復帰
          this._glitchGain.gain.setValueAtTime(0.1, now);
          this._glitchGain.gain.setTargetAtTime(1.0, now + 0.02, 0.01);
          break;
        case 3:
          // 長めのドロップアウト (50-200ms)
          this._glitchGain.gain.setValueAtTime(0, now);
          this._glitchGain.gain.setValueAtTime(1.0, now + 0.05 + seedManager.next() * 0.15);
          break;
      }
      this._isGlitching = true;
    }
  }

  // ==========================================================
  // AudioContext の再開（スリープ復帰用）
  // ==========================================================
  async resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
        return true;
      } catch (e) {
        console.warn('[AudioEngine] resume failed:', e);
        return false;
      }
    }
    return true;
  }

  // ==========================================================
  // アナライザデータ取得（ビジュアライザ用）
  // ==========================================================
  getAnalyserData() {
    if (!this.analyser) return null;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(data);
    return data;
  }

  getFrequencyData() {
    if (!this.analyser) return null;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    return data;
  }

  // ==========================================================
  // 破棄
  // ==========================================================
  destroy() {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export { AudioEngine };
