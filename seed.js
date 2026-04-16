/**
 * seed.js — シード管理と再現可能な擬似乱数生成器
 *
 * Mulberry32 アルゴリズムによる決定論的 PRNG を提供する。
 * 同一シードからは常に同一の乱数列が生成されるため、
 * 音響生成の完全再現が可能。
 *
 * シードは URL クエリパラメータ (?seed=xxx) または
 * テキスト入力で共有できる。
 */

// ============================================================
// シード値からハッシュ整数を生成する（文字列→数値変換）
// ============================================================
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + ch;
    hash = hash & hash; // 32bit 整数に変換
  }
  return Math.abs(hash);
}

// ============================================================
// Mulberry32 — 高速 32bit PRNG
// 戻り値: 0 以上 1 未満の浮動小数点数を返す関数
// ============================================================
function mulberry32(seed) {
  let s = seed | 0;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================
// SeedManager クラス
// ============================================================
class SeedManager {
  constructor() {
    this.seedValue = null; // 現在のシード文字列
    this.seedInt = 0;      // 数値変換後のシード
    this.rng = null;       // PRNG 関数
    this.callCount = 0;    // 乱数の呼び出し回数（デバッグ用）
  }

  /**
   * シードを設定し PRNG を初期化する
   * @param {string|number} seed - シード値（文字列または数値）
   */
  setSeed(seed) {
    if (typeof seed === 'number') {
      this.seedValue = String(seed);
      this.seedInt = seed;
    } else {
      this.seedValue = seed;
      this.seedInt = hashString(seed);
    }
    // シードが 0 の場合のフォールバック
    if (this.seedInt === 0) this.seedInt = 42;
    this.rng = mulberry32(this.seedInt);
    this.callCount = 0;
  }

  /**
   * ランダムなシード文字列を生成して設定する
   * @returns {string} 生成されたシード文字列
   */
  randomize() {
    // 16進数8桁のランダムシード
    const raw = Math.random().toString(16).slice(2, 10).toUpperCase();
    const seed = 'S-' + raw;
    this.setSeed(seed);
    return seed;
  }

  /**
   * URL クエリパラメータからシードを読み込む
   * なければランダム生成する
   * @returns {string} 使用されたシード文字列
   */
  initFromURL() {
    const params = new URLSearchParams(window.location.search);
    const urlSeed = params.get('seed');
    if (urlSeed) {
      this.setSeed(urlSeed);
      return urlSeed;
    }
    return this.randomize();
  }

  /**
   * 現在のシードを URL クエリパラメータに反映する
   */
  updateURL() {
    const url = new URL(window.location);
    url.searchParams.set('seed', this.seedValue);
    window.history.replaceState(null, '', url.toString());
  }

  /**
   * 0 以上 1 未満の擬似乱数を返す
   * @returns {number}
   */
  next() {
    this.callCount++;
    return this.rng();
  }

  /**
   * min 以上 max 未満の擬似乱数（浮動小数）を返す
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  range(min, max) {
    return min + this.next() * (max - min);
  }

  /**
   * min 以上 max 以下の擬似乱数（整数）を返す
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  intRange(min, max) {
    return Math.floor(this.range(min, max + 1));
  }

  /**
   * 指定確率で true を返す
   * @param {number} probability - 0〜1 の確率
   * @returns {boolean}
   */
  chance(probability) {
    return this.next() < probability;
  }

  /**
   * 配列からランダムに一つ選ぶ
   * @param {Array} arr
   * @returns {*}
   */
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }

  /**
   * シード情報をエクスポート文字列として返す
   * @returns {string}
   */
  exportSeed() {
    return this.seedValue;
  }

  /**
   * エクスポート文字列からシードをインポートする
   * @param {string} seedStr
   */
  importSeed(seedStr) {
    if (seedStr && seedStr.trim().length > 0) {
      this.setSeed(seedStr.trim());
    }
  }
}

// グローバルシングルトン
const seedManager = new SeedManager();

export { seedManager, SeedManager, mulberry32, hashString };
