/**
 * app.js — メインアプリケーションコントローラ
 *
 * 各モジュールを統合し、UI バインディングとメインループを管理する。
 * - seed.js      : シード管理・PRNG
 * - state-machine.js : 構造エンジン（有限状態機械）
 * - audio-engine.js  : 音響生成
 * - visualizer.js    : Canvas ビジュアライザ
 *
 * iPhone Safari 制約への対応:
 * - AudioContext はユーザー操作（タッチ）後に初期化
 * - visibilitychange でスリープ復帰を検知
 */

import { seedManager } from './seed.js';
import { StructureEngine } from './state-machine.js';
import { AudioEngine } from './audio-engine.js';
import { Visualizer } from './visualizer.js';

// ============================================================
// アプリケーション状態
// ============================================================
const app = {
  audioEngine: null,
  structureEngine: null,
  visualizer: null,
  isPlaying: false,
  isInitialized: false,
  mainLoopId: null,
  lastTime: 0,
  errorCount: 0
};

// ============================================================
// DOM 要素の参照キャッシュ
// ============================================================
const dom = {};

/**
 * DOM 要素を取得してキャッシュする
 */
function cacheDOMElements() {
  dom.startBtn = document.getElementById('btn-start');
  dom.freezeBtn = document.getElementById('btn-freeze');
  dom.autoEvolveBtn = document.getElementById('btn-auto-evolve');
  dom.newSeedBtn = document.getElementById('btn-new-seed');
  dom.exportSeedBtn = document.getElementById('btn-export-seed');
  dom.importSeedBtn = document.getElementById('btn-import-seed');

  dom.volumeSlider = document.getElementById('slider-volume');
  dom.densitySlider = document.getElementById('slider-density');
  dom.brightnessSlider = document.getElementById('slider-brightness');
  dom.noiseSlider = document.getElementById('slider-noise');
  dom.glitchSlider = document.getElementById('slider-glitch');
  dom.speedSlider = document.getElementById('slider-speed');

  dom.volumeValue = document.getElementById('value-volume');
  dom.densityValue = document.getElementById('value-density');
  dom.brightnessValue = document.getElementById('value-brightness');
  dom.noiseValue = document.getElementById('value-noise');
  dom.glitchValue = document.getElementById('value-glitch');
  dom.speedValue = document.getElementById('value-speed');

  dom.stateLabel = document.getElementById('info-state');
  dom.densityInfo = document.getElementById('info-density');
  dom.freqRange = document.getElementById('info-freq');
  dom.seedDisplay = document.getElementById('info-seed');
  dom.errorDisplay = document.getElementById('error-display');

  dom.canvas = document.getElementById('visualizer-canvas');
}

// ============================================================
// エラー表示
// ============================================================
function showError(message) {
  app.errorCount++;
  if (dom.errorDisplay) {
    dom.errorDisplay.textContent = `[ERR ${app.errorCount}] ${message}`;
    dom.errorDisplay.style.display = 'block';
  }
  console.error('[pulse-music]', message);
}

function clearError() {
  if (dom.errorDisplay) {
    dom.errorDisplay.style.display = 'none';
  }
}

// ============================================================
// 初期化（ユーザー操作後に呼ばれる）
// ============================================================
async function initAudio() {
  if (app.isInitialized) return true;

  try {
    // シード初期化
    const seed = seedManager.initFromURL();
    updateSeedDisplay(seed);

    // 構造エンジン初期化
    app.structureEngine = new StructureEngine();
    app.structureEngine.init();
    app.structureEngine.onStateChange = (state, profile) => {
      updateStateDisplay();
    };

    // オーディオエンジン初期化
    app.audioEngine = new AudioEngine();
    await app.audioEngine.init();

    // ビジュアライザ初期化
    app.visualizer = new Visualizer(dom.canvas, app.audioEngine);

    // スライダーの初期値をエンジンに反映
    syncSlidersToEngine();

    app.isInitialized = true;
    clearError();
    return true;
  } catch (e) {
    showError('オーディオ初期化に失敗: ' + e.message);
    return false;
  }
}

// ============================================================
// 再生開始 / 停止
// ============================================================
async function togglePlay() {
  if (!app.isInitialized) {
    const ok = await initAudio();
    if (!ok) return;
  }

  if (app.isPlaying) {
    stopPlayback();
  } else {
    startPlayback();
  }
}

function startPlayback() {
  app.isPlaying = true;
  dom.startBtn.textContent = 'STOP';
  dom.startBtn.classList.add('active');

  // 構造エンジンリセット
  app.structureEngine.init();

  // オーディオ開始
  app.audioEngine.start();
  app.visualizer.start();

  // メインループ開始
  app.lastTime = performance.now();
  mainLoop();

  updateStateDisplay();
}

function stopPlayback() {
  app.isPlaying = false;
  dom.startBtn.textContent = 'START';
  dom.startBtn.classList.remove('active');

  app.audioEngine.stop();
  app.visualizer.stop();

  if (app.mainLoopId) {
    cancelAnimationFrame(app.mainLoopId);
    app.mainLoopId = null;
  }
}

// ============================================================
// メインループ — 構造エンジンの更新とパラメータ伝搬
// ============================================================
function mainLoop() {
  if (!app.isPlaying) return;

  const now = performance.now();
  const dt = (now - app.lastTime) / 1000; // 秒に変換
  app.lastTime = now;

  // デルタタイムの異常値を抑制（タブ非アクティブ復帰時など）
  const safeDt = Math.min(dt, 0.1);

  // 構造エンジン更新
  app.structureEngine.update(safeDt);

  // 構造パラメータをオーディオエンジンに伝搬
  app.audioEngine.stateParams = app.structureEngine.params;

  // UI 情報更新（4フレームに1回で負荷軽減）
  if (Math.floor(now / 100) % 4 === 0) {
    updateStateDisplay();
  }

  app.mainLoopId = requestAnimationFrame(mainLoop);
}

// ============================================================
// UI 更新
// ============================================================
function updateStateDisplay() {
  if (!app.structureEngine) return;

  const info = app.structureEngine.getInfo();

  if (dom.stateLabel) {
    dom.stateLabel.textContent = info.label;
    // 状態に応じて微妙な色変化
    dom.stateLabel.className = 'state-value state-' + info.state;
  }
  if (dom.densityInfo) {
    dom.densityInfo.textContent = (info.density * 100).toFixed(1) + '%';
  }
  if (dom.freqRange) {
    dom.freqRange.textContent = info.freqMin + ' – ' + info.freqMax + ' Hz';
  }
}

function updateSeedDisplay(seed) {
  if (dom.seedDisplay) {
    dom.seedDisplay.textContent = seed || seedManager.seedValue;
  }
}

// ============================================================
// スライダー → エンジンの同期
// ============================================================
function syncSlidersToEngine() {
  if (!app.audioEngine) return;

  const vol = parseFloat(dom.volumeSlider.value);
  app.audioEngine.setMasterVolume(vol);
  dom.volumeValue.textContent = Math.round(vol * 100) + '%';

  const density = parseFloat(dom.densitySlider.value);
  app.audioEngine.densityParam = density;
  dom.densityValue.textContent = Math.round(density * 100) + '%';

  const brightness = parseFloat(dom.brightnessSlider.value);
  app.audioEngine.brightnessParam = brightness;
  dom.brightnessValue.textContent = Math.round(brightness * 100) + '%';

  const noise = parseFloat(dom.noiseSlider.value);
  app.audioEngine.noiseAmountParam = noise;
  dom.noiseValue.textContent = Math.round(noise * 100) + '%';

  const glitch = parseFloat(dom.glitchSlider.value);
  app.audioEngine.glitchAmountParam = glitch;
  dom.glitchValue.textContent = Math.round(glitch * 100) + '%';

  const speed = parseFloat(dom.speedSlider.value);
  if (app.structureEngine) {
    app.structureEngine.stateSpeed = speed;
  }
  dom.speedValue.textContent = speed.toFixed(1) + 'x';
}

// ============================================================
// イベントリスナーのバインド
// ============================================================
function bindEvents() {
  // --- Start / Stop ---
  dom.startBtn.addEventListener('click', togglePlay);
  // iOS Safari: touchend でも AudioContext resume を試みる
  dom.startBtn.addEventListener('touchend', (e) => {
    e.preventDefault();
    togglePlay();
  });

  // --- Freeze ---
  dom.freezeBtn.addEventListener('click', () => {
    if (!app.structureEngine) return;
    const frozen = app.structureEngine.toggleFreeze();
    dom.freezeBtn.textContent = frozen ? 'UNFREEZE' : 'FREEZE';
    dom.freezeBtn.classList.toggle('active', frozen);
  });

  // --- Auto Evolve ---
  dom.autoEvolveBtn.addEventListener('click', () => {
    if (!app.structureEngine) return;
    const auto = app.structureEngine.toggleAutoEvolve();
    dom.autoEvolveBtn.textContent = auto ? 'AUTO: ON' : 'AUTO: OFF';
    dom.autoEvolveBtn.classList.toggle('active', auto);
  });

  // --- New Seed ---
  dom.newSeedBtn.addEventListener('click', () => {
    const newSeed = seedManager.randomize();
    seedManager.updateURL();
    updateSeedDisplay(newSeed);
    // 再生中なら構造エンジンをリセット
    if (app.structureEngine && app.isPlaying) {
      app.structureEngine.init();
      // ノイズバッファも再生成
      app.audioEngine._createNoiseBuffer();
      if (app.audioEngine._noiseSource) {
        app.audioEngine._startNoise();
      }
    }
  });

  // --- Export Seed ---
  dom.exportSeedBtn.addEventListener('click', () => {
    const seed = seedManager.exportSeed();
    // クリップボードにコピー
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(seed).then(() => {
        dom.exportSeedBtn.textContent = 'COPIED!';
        setTimeout(() => { dom.exportSeedBtn.textContent = 'EXPORT'; }, 1500);
      }).catch(() => {
        // フォールバック: プロンプト表示
        window.prompt('Seed をコピーしてください:', seed);
      });
    } else {
      window.prompt('Seed をコピーしてください:', seed);
    }
  });

  // --- Import Seed ---
  dom.importSeedBtn.addEventListener('click', () => {
    const input = window.prompt('Seed を入力してください:');
    if (input && input.trim()) {
      seedManager.importSeed(input);
      seedManager.updateURL();
      updateSeedDisplay();
      if (app.structureEngine && app.isPlaying) {
        app.structureEngine.init();
        app.audioEngine._createNoiseBuffer();
        if (app.audioEngine._noiseSource) {
          app.audioEngine._startNoise();
        }
      }
    }
  });

  // --- スライダー ---
  const sliders = [
    dom.volumeSlider, dom.densitySlider, dom.brightnessSlider,
    dom.noiseSlider, dom.glitchSlider, dom.speedSlider
  ];
  sliders.forEach(slider => {
    if (slider) {
      slider.addEventListener('input', syncSlidersToEngine);
    }
  });

  // --- スリープ復帰対応 ---
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && app.isPlaying) {
      // AudioContext がサスペンドされている場合は再開を試みる
      if (app.audioEngine) {
        const resumed = await app.audioEngine.resume();
        if (!resumed) {
          showError('音声コンテキスト再開に失敗。タップで再開してください。');
        } else {
          clearError();
        }
      }
    }
  });

  // --- iOS タッチでの AudioContext 再開 ---
  document.addEventListener('touchstart', async () => {
    if (app.audioEngine && app.audioEngine.ctx &&
        app.audioEngine.ctx.state === 'suspended') {
      await app.audioEngine.resume();
    }
  }, { once: false, passive: true });
}

// ============================================================
// PWA Service Worker 登録
// ============================================================
function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js')
      .then(reg => {
        console.log('[PWA] Service Worker registered:', reg.scope);
      })
      .catch(err => {
        console.warn('[PWA] Service Worker registration failed:', err);
      });
  }
}

// ============================================================
// アプリ起動
// ============================================================
function boot() {
  cacheDOMElements();
  bindEvents();
  registerServiceWorker();

  // URL からシード読み込み（表示のみ、AudioContext はまだ作らない）
  const params = new URLSearchParams(window.location.search);
  const urlSeed = params.get('seed');
  if (urlSeed && dom.seedDisplay) {
    dom.seedDisplay.textContent = urlSeed;
  }

  console.log('[pulse-music] Ready. Tap START to begin.');
}

// DOM 読み込み完了後に起動
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
