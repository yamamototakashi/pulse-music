/**
 * visualizer.js — モノクロ・ミニマルなビジュアライザ
 *
 * 2つの描画モードを Canvas 上に重ねて表示:
 *   1. ビット列 / パルス列 — 横に流れるデータストリーム風
 *   2. 波形ビュー — オーディオ解析ベースの単純な波形
 *
 * 描画負荷を最小限に抑えるため:
 *   - requestAnimationFrame を使用
 *   - 解像度を CSS サイズの半分に制限（Retina 不要）
 *   - 複雑なエフェクトは使わない
 */

// ============================================================
// Visualizer クラス
// ============================================================
class Visualizer {
  /**
   * @param {HTMLCanvasElement} canvas - 描画先 Canvas
   * @param {AudioEngine} audioEngine - オーディオエンジン参照
   */
  constructor(canvas, audioEngine) {
    this.canvas = canvas;
    this.canvasCtx = canvas.getContext('2d');
    this.audioEngine = audioEngine;
    this.isRunning = false;
    this._animFrameId = null;

    // ビット列バッファ（横スクロール用）
    this._bitStreamWidth = 0;
    this._bitStream = [];

    // 色設定（モノクロ基調）
    this.colors = {
      bg: '#0a0a0a',
      waveform: '#c0c0c0',
      bitOn: '#e0e0e0',
      bitOff: '#1a1a1a',
      accent: '#505050',
      text: '#666666',
      gridLine: '#181818'
    };

    this._resize();

    // リサイズ対応
    this._resizeHandler = () => this._resize();
    window.addEventListener('resize', this._resizeHandler);
  }

  // ==========================================================
  // Canvas サイズ調整
  // ==========================================================
  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    // 描画負荷軽減のためピクセル比は 1 に固定
    this.canvas.width = rect.width;
    this.canvas.height = rect.height;
    this.width = this.canvas.width;
    this.height = this.canvas.height;

    // ビット列幅をリセット
    this._bitStreamWidth = Math.floor(this.width / 3);
    // バッファが短ければ拡張
    while (this._bitStream.length < this._bitStreamWidth) {
      this._bitStream.push(0);
    }
  }

  // ==========================================================
  // 描画ループ開始
  // ==========================================================
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._draw();
  }

  // ==========================================================
  // 描画ループ停止
  // ==========================================================
  stop() {
    this.isRunning = false;
    if (this._animFrameId) {
      cancelAnimationFrame(this._animFrameId);
      this._animFrameId = null;
    }
    // 停止時は黒で塗りつぶし
    this._clear();
  }

  // ==========================================================
  // メイン描画ループ
  // ==========================================================
  _draw() {
    if (!this.isRunning) return;

    this._clear();
    this._drawGrid();

    // オーディオデータ取得
    const waveData = this.audioEngine.getAnalyserData();
    const freqData = this.audioEngine.getFrequencyData();

    if (waveData) {
      // 上半分: ビット列 / パルス列
      this._drawBitStream(waveData, freqData);
      // 下半分: 波形
      this._drawWaveform(waveData);
    }

    this._animFrameId = requestAnimationFrame(() => this._draw());
  }

  // ==========================================================
  // 画面クリア
  // ==========================================================
  _clear() {
    this.canvasCtx.fillStyle = this.colors.bg;
    this.canvasCtx.fillRect(0, 0, this.width, this.height);
  }

  // ==========================================================
  // 背景グリッド（研究機器風の罫線）
  // ==========================================================
  _drawGrid() {
    const ctx = this.canvasCtx;
    ctx.strokeStyle = this.colors.gridLine;
    ctx.lineWidth = 0.5;

    // 水平線
    const hStep = this.height / 8;
    for (let y = hStep; y < this.height; y += hStep) {
      ctx.beginPath();
      ctx.moveTo(0, Math.floor(y) + 0.5);
      ctx.lineTo(this.width, Math.floor(y) + 0.5);
      ctx.stroke();
    }

    // 垂直線
    const vStep = this.width / 12;
    for (let x = vStep; x < this.width; x += vStep) {
      ctx.beginPath();
      ctx.moveTo(Math.floor(x) + 0.5, 0);
      ctx.lineTo(Math.floor(x) + 0.5, this.height);
      ctx.stroke();
    }
  }

  // ==========================================================
  // ビット列 / バーコード / パルス列描画
  // 上半分に横スクロールで表示
  // ==========================================================
  _drawBitStream(waveData, freqData) {
    const ctx = this.canvasCtx;
    const halfH = Math.floor(this.height * 0.45);
    const barWidth = 3; // 各ビットの幅
    const maxBars = Math.floor(this.width / barWidth);

    // 新しいデータポイントを追加（オーディオデータから生成）
    if (waveData) {
      // 波形の瞬時値をビット化
      const sample = waveData[0]; // 0-255
      const normalized = (sample - 128) / 128; // -1 to 1
      const bitValue = Math.abs(normalized);
      this._bitStream.push(bitValue);
    }

    // バッファを適切な長さに維持
    while (this._bitStream.length > maxBars + 10) {
      this._bitStream.shift();
    }

    // 描画
    const startIdx = Math.max(0, this._bitStream.length - maxBars);
    for (let i = startIdx; i < this._bitStream.length; i++) {
      const x = (i - startIdx) * barWidth;
      const val = this._bitStream[i];

      // しきい値でバイナリ化（ただし元の値で高さを変調）
      if (val > 0.05) {
        // アクティブなビット: 明るさは値に応じる
        const brightness = Math.floor(80 + val * 175);
        const barHeight = 2 + val * (halfH - 4);
        const y = (halfH - barHeight) / 2;

        ctx.fillStyle = `rgb(${brightness},${brightness},${brightness})`;
        ctx.fillRect(x, y, barWidth - 1, barHeight);
      } else {
        // 無音ビット: 極薄い線
        ctx.fillStyle = this.colors.bitOff;
        ctx.fillRect(x, halfH / 2 - 1, barWidth - 1, 2);
      }
    }

    // スキャンライン（最右端に白い縦線）
    const scanX = Math.min(
      (this._bitStream.length - startIdx) * barWidth,
      this.width - 1
    );
    ctx.strokeStyle = this.colors.waveform;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(scanX, 0);
    ctx.lineTo(scanX, halfH);
    ctx.stroke();
    ctx.globalAlpha = 1.0;

    // 周波数データを小さなスペクトル棒グラフとして右端に表示
    if (freqData) {
      const specWidth = 40;
      const specX = this.width - specWidth - 4;
      const binCount = Math.min(freqData.length, 32);
      const binHeight = halfH / binCount;

      for (let i = 0; i < binCount; i++) {
        const val = freqData[i] / 255;
        const barW = val * (specWidth - 2);
        const brightness = Math.floor(40 + val * 80);
        ctx.fillStyle = `rgb(${brightness},${brightness},${brightness})`;
        ctx.fillRect(specX, i * binHeight, barW, binHeight - 1);
      }
    }
  }

  // ==========================================================
  // 波形描画（オシロスコープ風）
  // 下半分に表示
  // ==========================================================
  _drawWaveform(waveData) {
    const ctx = this.canvasCtx;
    const topY = Math.floor(this.height * 0.5);
    const areaH = this.height - topY;
    const centerY = topY + areaH / 2;

    // 中心線（薄い）
    ctx.strokeStyle = this.colors.accent;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, centerY);
    ctx.lineTo(this.width, centerY);
    ctx.stroke();

    if (!waveData || waveData.length === 0) return;

    // 波形描画
    ctx.strokeStyle = this.colors.waveform;
    ctx.lineWidth = 1;
    ctx.beginPath();

    const sliceWidth = this.width / waveData.length;
    let x = 0;

    for (let i = 0; i < waveData.length; i++) {
      const v = (waveData[i] - 128) / 128; // -1 to 1
      const y = centerY + v * (areaH * 0.4);

      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      x += sliceWidth;
    }

    ctx.stroke();

    // ドット表示（サンプルポイントを等間隔で表示）
    ctx.fillStyle = this.colors.waveform;
    const dotInterval = Math.max(4, Math.floor(waveData.length / 32));
    for (let i = 0; i < waveData.length; i += dotInterval) {
      const v = (waveData[i] - 128) / 128;
      const dx = i * sliceWidth;
      const dy = centerY + v * (areaH * 0.4);
      ctx.fillRect(dx - 1, dy - 1, 2, 2);
    }
  }

  // ==========================================================
  // 破棄
  // ==========================================================
  destroy() {
    this.stop();
    window.removeEventListener('resize', this._resizeHandler);
  }
}

export { Visualizer };
