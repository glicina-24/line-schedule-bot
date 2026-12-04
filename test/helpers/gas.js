// GAS の実行環境をまねる最小限のモック。src/main.js を vm で読み込んで、関数をそのまま呼べるようにする。
// 本物と同じなのは、main.js が使っている範囲（シート、プロパティ、ロック、キャッシュ、UrlFetch、日付整形）だけ。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const MAIN_JS = path.join(__dirname, '..', '..', 'src', 'main.js');

/** メモリ上のシート。values は2次元配列（1行目が見出し） */
function createSheet(name, rows) {
  let values = rows ? rows.map(r => r.slice()) : [];
  const sheet = {
    name,
    get values() { return values; },
    getName: () => name,
    setName: n => { name = n; sheet.name = n; return sheet; },
    getLastRow: () => values.length,
    getLastColumn: () => values.reduce((m, r) => Math.max(m, r.length), 0),
    getMaxRows: () => Math.max(values.length, 1000),
    setFrozenRows: () => sheet,
    getRange(row, col, numRows = 1, numCols = 1) {
      const range = {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = [];
            for (let c = 0; c < numCols; c++) {
              const v = (values[row - 1 + r] || [])[col - 1 + c];
              line.push(v === undefined ? '' : v);
            }
            out.push(line);
          }
          return out;
        },
        setValues(data) {
          data.forEach((line, r) => line.forEach((v, c) => {
            const ri = row - 1 + r;
            while (values.length <= ri) values.push([]);
            values[ri][col - 1 + c] = v;
          }));
          return range;
        },
        setValue(v) { return range.setValues([[v]]); },
        setNumberFormat: () => range,
        setFontWeight: () => range,
      };
      return range;
    },
  };
  return sheet;
}

/**
 * GAS 環境を作って main.js を読み込む。
 * opts.now: 「今」の時刻（Date）。new Date() と Utilities.formatDate がこれを使う
 * opts.props: スクリプトプロパティの初期値
 * opts.sheets: { polls: [[...見出し], [...行]], ... } 省略時は見出しだけのシート
 * opts.fetch: (url, options) => { code, body } UrlFetchApp の応答を決める関数
 */
function createGas(opts = {}) {
  const props = Object.assign({}, opts.props);
  const fetchLog = [];
  const cache = new Map();
  let now = opts.now || new Date('2026-11-27T20:00:00+09:00');

  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  }

  const sheets = {};
  const ss = {
    getSheetByName: n => Object.values(sheets).find(s => s.getName() === n) || null,
    insertSheet: n => { sheets[n] = createSheet(n, []); return sheets[n]; },
  };

  // Asia/Tokyo 固定で 'yyyy-MM-dd' / 'yyyy-MM-dd HH:mm:ss' / 'yyyyMMdd' を返す
  function formatDate(date, tz, pattern) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map(x => [x.type, x.value]));
    return pattern.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day)
      .replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
  }

  const triggers = (opts.triggers || []).map(h => ({ handler: h }));
  const ctx = {
    console: opts.console || { log() {}, warn() {}, error() {} },
    Date: FakeDate,
    JSON, Math, Object, String, Number, Array, Error, RegExp, Intl,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: {
      getScriptCache: () => ({
        get: k => (cache.has(k) ? cache.get(k) : null),
        put: (k, v) => { cache.set(k, v); },
      }),
    },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    // トリガー: 作ったものを triggers に { handler, weekDay, hour, tz } で残す
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' },
      getProjectTriggers: () => triggers.map(t => ({ getHandlerFunction: () => t.handler, _t: t })),
      deleteTrigger: x => { triggers.splice(triggers.indexOf(x._t), 1); },
      newTrigger: handler => {
        const t = { handler };
        const b = {
          timeBased: () => b,
          onWeekDay: d => { t.weekDay = d; return b; },
          atHour: h => { t.hour = h; return b; },
          inTimezone: z => { t.tz = z; return b; },
          create: () => { triggers.push(t); return t; },
        };
        return b;
      },
    },
    UrlFetchApp: {
      fetch(url, options) {
        fetchLog.push({ url, options, payload: parsePayload(options) });
        const r = (opts.fetch && opts.fetch(url, options)) || { code: 200, body: '{}' };
        return { getResponseCode: () => r.code, getContentText: () => r.body };
      },
    },
    Utilities: {
      formatDate,
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (alg, s) => Array.from(crypto.createHash(alg).update(s).digest()),
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: text => {
        const out = { text, mime: 'text', setMimeType: m => { out.mime = m; return out; } };
        return out;
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(MAIN_JS, 'utf8'), ctx, { filename: 'src/main.js' });

  // 見出しは main.js の HEADERS を使う
  const HEADERS = vm.runInContext('HEADERS', ctx);
  ['polls', 'members', 'votes'].forEach(n => {
    const rows = (opts.sheets && opts.sheets[n]) || [];
    sheets[n] = createSheet(n, [HEADERS[n]].concat(rows));
  });

  return {
    ctx,
    props,
    fetchLog,
    triggers,
    sheets,
    HEADERS,
    setNow: d => { now = d; },
    /** main.js の関数を呼ぶ（vm の中の値は JSON で取り出して比較しやすくする） */
    call(name, ...args) {
      ctx.__args = args;
      return toPlain(vm.runInContext(`${name}(...__args)`, ctx));
    },
    /** シートを {列名: 値} の配列で読む */
    rows(name) {
      const [head, ...rest] = sheets[name].values;
      return rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
    },
    /** LINE への push / reply の送信内容 */
    linePosts(kind) {
      return fetchLog.filter(f => f.url.endsWith('/message/' + kind)).map(f => f.payload);
    },
  };
}

function parsePayload(options) {
  if (!options || options.payload === undefined) return null;
  if (typeof options.payload === 'string') {
    try { return JSON.parse(options.payload); } catch (e) { return options.payload; }
  }
  return toPlain(options.payload); // vm の中のオブジェクトを普通のオブジェクトにする
}

function toPlain(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

module.exports = { createGas };
