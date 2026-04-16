/**
 * state-machine.js — 構造エンジン用有限状態機械
 *
 * 音響生成の時間構造を制御する。
 * 6つの状態（sparse, scan, burst, silence, dense, collapse）を
 * 確率的に遷移し、各状態がイベント密度・周波数範囲・
 * ノイズ量・無音率を決定する。
 *
 * ポップス的な小節構造は意図的に排除し、
 * 不規則かつ冷たい時間進行を実現する。
 */

import { seedManager } from './seed.js';

// ============================================================
// 状態定義
// 各状態は音響パラメータのプロファイルを持つ
// ============================================================
const STATE_PROFILES = {
  sparse: {
    label: 'SPARSE',
    density: 0.08,         // イベント密度（0-1）
    freqMin: 60,           // 周波数下限 (Hz)
    freqMax: 2000,         // 周波数上限 (Hz)
    noiseAmount: 0.05,     // ノイズ量
    silenceProb: 0.6,      // 無音確率
    clickRate: 0.1,        // クリック発生率
    glitchProb: 0.02,      // グリッチ確率
    description: '疎 — ほぼ無音に近い、わずかな点描'
  },
  scan: {
    label: 'SCAN',
    density: 0.3,
    freqMin: 100,
    freqMax: 8000,
    noiseAmount: 0.15,
    silenceProb: 0.2,
    clickRate: 0.4,
    glitchProb: 0.05,
    description: '走査 — 周波数空間を探索するように音が動く'
  },
  burst: {
    label: 'BURST',
    density: 0.7,
    freqMin: 200,
    freqMax: 12000,
    noiseAmount: 0.4,
    silenceProb: 0.05,
    clickRate: 0.8,
    glitchProb: 0.15,
    description: '噴出 — 高密度の音響イベントが集中'
  },
  silence: {
    label: 'SILENCE',
    density: 0.01,
    freqMin: 20,
    freqMax: 200,
    noiseAmount: 0.0,
    silenceProb: 0.95,
    clickRate: 0.0,
    glitchProb: 0.0,
    description: '沈黙 — ほぼ完全な無音'
  },
  dense: {
    label: 'DENSE',
    density: 0.85,
    freqMin: 40,
    freqMax: 16000,
    noiseAmount: 0.6,
    silenceProb: 0.02,
    clickRate: 0.9,
    glitchProb: 0.1,
    description: '過密 — 音が充填され飽和に近づく'
  },
  collapse: {
    label: 'COLLAPSE',
    density: 0.5,
    freqMin: 30,
    freqMax: 6000,
    noiseAmount: 0.3,
    silenceProb: 0.3,
    clickRate: 0.5,
    glitchProb: 0.4,
    description: '崩壊 — 構造が崩れ、断続的にグリッチが発生'
  }
};

// ============================================================
// 状態遷移確率テーブル
// 各状態から次の状態への遷移確率（合計 1.0）
// ============================================================
const TRANSITIONS = {
  sparse:   { sparse: 0.20, scan: 0.30, burst: 0.10, silence: 0.25, dense: 0.05, collapse: 0.10 },
  scan:     { sparse: 0.15, scan: 0.15, burst: 0.25, silence: 0.10, dense: 0.20, collapse: 0.15 },
  burst:    { sparse: 0.10, scan: 0.10, burst: 0.10, silence: 0.20, dense: 0.25, collapse: 0.25 },
  silence:  { sparse: 0.35, scan: 0.25, burst: 0.05, silence: 0.15, dense: 0.05, collapse: 0.15 },
  dense:    { sparse: 0.05, scan: 0.15, burst: 0.15, silence: 0.15, dense: 0.15, collapse: 0.35 },
  collapse: { sparse: 0.25, scan: 0.20, burst: 0.10, silence: 0.25, dense: 0.10, collapse: 0.10 }
};

// 状態名リスト
const STATE_NAMES = Object.keys(STATE_PROFILES);

// ============================================================
// StructureEngine クラス
// ============================================================
class StructureEngine {
  constructor() {
    this.currentState = 'sparse';    // 現在の状態
    this.stateTime = 0;              // 現在の状態に入ってからの経過時間 (秒)
    this.stateDuration = 0;          // 現在の状態の持続時間 (秒)
    this.frozen = false;             // Freeze 状態
    this.autoEvolve = true;          // 自動遷移 ON/OFF
    this.stateSpeed = 1.0;           // 状態遷移速度倍率
    this.transitionCount = 0;        // 遷移回数

    // 現在の補間済みパラメータ
    this.params = { ...STATE_PROFILES.sparse };

    // 遷移中の補間用
    this._prevParams = null;
    this._nextParams = null;
    this._transitionProgress = 1.0;  // 1.0 = 遷移完了
    this._transitionDuration = 2.0;  // 遷移にかかる秒数

    // コールバック
    this.onStateChange = null;
  }

  /**
   * エンジンを初期化（またはリセット）する
   */
  init() {
    this.currentState = seedManager.pick(STATE_NAMES);
    this.stateTime = 0;
    this.stateDuration = this._calcDuration();
    this.transitionCount = 0;
    this._transitionProgress = 1.0;
    this.params = { ...STATE_PROFILES[this.currentState] };
    this._prevParams = null;
    this._nextParams = null;
  }

  /**
   * 現在の状態の持続時間を PRNG で決定する
   * 状態によって傾向が異なる
   * @returns {number} 秒数
   */
  _calcDuration() {
    const base = {
      sparse: [4, 15],
      scan: [5, 20],
      burst: [2, 8],
      silence: [2, 12],
      dense: [3, 10],
      collapse: [2, 7]
    };
    const [min, max] = base[this.currentState] || [3, 10];
    return seedManager.range(min, max);
  }

  /**
   * 確率分布に従って次の状態を選ぶ
   * @returns {string} 次の状態名
   */
  _pickNextState() {
    const probs = TRANSITIONS[this.currentState];
    let r = seedManager.next();
    let cumulative = 0;
    for (const state of STATE_NAMES) {
      cumulative += probs[state];
      if (r < cumulative) return state;
    }
    // 浮動小数点誤差のフォールバック
    return STATE_NAMES[STATE_NAMES.length - 1];
  }

  /**
   * 状態を強制的に設定する（遷移アニメーション付き）
   * @param {string} stateName
   */
  forceState(stateName) {
    if (!STATE_PROFILES[stateName]) return;
    this._beginTransition(stateName);
  }

  /**
   * 状態遷移を開始する
   * @param {string} nextState
   */
  _beginTransition(nextState) {
    this._prevParams = { ...this.params };
    this._nextParams = { ...STATE_PROFILES[nextState] };
    this._transitionProgress = 0;
    this._transitionDuration = seedManager.range(1.0, 3.5);

    this.currentState = nextState;
    this.stateTime = 0;
    this.stateDuration = this._calcDuration();
    this.transitionCount++;

    if (this.onStateChange) {
      this.onStateChange(nextState, STATE_PROFILES[nextState]);
    }
  }

  /**
   * 毎フレーム呼ばれる更新関数
   * @param {number} dt - デルタタイム (秒)
   */
  update(dt) {
    if (this.frozen) return;

    const scaledDt = dt * this.stateSpeed;

    // 遷移補間の更新
    if (this._transitionProgress < 1.0) {
      this._transitionProgress += scaledDt / this._transitionDuration;
      if (this._transitionProgress >= 1.0) {
        this._transitionProgress = 1.0;
      }
      this._interpolateParams();
    }

    // 状態時間の更新
    this.stateTime += scaledDt;

    // 自動遷移チェック
    if (this.autoEvolve && this.stateTime >= this.stateDuration) {
      const next = this._pickNextState();
      this._beginTransition(next);
    }
  }

  /**
   * 前後のパラメータを線形補間する
   */
  _interpolateParams() {
    if (!this._prevParams || !this._nextParams) {
      this.params = { ...STATE_PROFILES[this.currentState] };
      return;
    }

    // スムースステップ補間（急激な変化を避ける）
    const t = this._smoothstep(this._transitionProgress);

    this.params.density = this._lerp(this._prevParams.density, this._nextParams.density, t);
    this.params.freqMin = this._lerp(this._prevParams.freqMin, this._nextParams.freqMin, t);
    this.params.freqMax = this._lerp(this._prevParams.freqMax, this._nextParams.freqMax, t);
    this.params.noiseAmount = this._lerp(this._prevParams.noiseAmount, this._nextParams.noiseAmount, t);
    this.params.silenceProb = this._lerp(this._prevParams.silenceProb, this._nextParams.silenceProb, t);
    this.params.clickRate = this._lerp(this._prevParams.clickRate, this._nextParams.clickRate, t);
    this.params.glitchProb = this._lerp(this._prevParams.glitchProb, this._nextParams.glitchProb, t);
    this.params.label = this._nextParams.label;
    this.params.description = this._nextParams.description;
  }

  /**
   * 線形補間
   */
  _lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /**
   * スムースステップ関数
   */
  _smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  /**
   * Freeze トグル
   */
  toggleFreeze() {
    this.frozen = !this.frozen;
    return this.frozen;
  }

  /**
   * Auto Evolve トグル
   */
  toggleAutoEvolve() {
    this.autoEvolve = !this.autoEvolve;
    return this.autoEvolve;
  }

  /**
   * 現在の状態情報を取得する（UI表示用）
   * @returns {object}
   */
  getInfo() {
    return {
      state: this.currentState,
      label: STATE_PROFILES[this.currentState].label,
      stateTime: this.stateTime.toFixed(1),
      stateDuration: this.stateDuration.toFixed(1),
      transitionCount: this.transitionCount,
      frozen: this.frozen,
      autoEvolve: this.autoEvolve,
      density: this.params.density,
      freqMin: Math.round(this.params.freqMin),
      freqMax: Math.round(this.params.freqMax),
      noiseAmount: this.params.noiseAmount,
      glitchProb: this.params.glitchProb
    };
  }
}

export { StructureEngine, STATE_PROFILES, STATE_NAMES };
