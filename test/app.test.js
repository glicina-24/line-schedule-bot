// docs/app.js（回答画面）の単体テスト。LIFF と GAS への fetch を差し替えて、画面の動きを確かめる。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const DOCS = path.join(__dirname, '..', 'docs');
const APP_JS = fs.readFileSync(path.join(DOCS, 'app.js'), 'utf8');
// <script> を外した index.html（LIFF SDK や config.js はテスト側で用意する）
const INDEX_HTML = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');

const DATES = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];

function makeState({ open = true, mine = {} } = {}) {
  return {
    poll: { id: '20261130', label: '11/30（月）〜12/6（日）', open },
    days: DATES.map((date, i) => ({
      date,
      label: `day${i}`,
      mine: mine[date] || '',
      count: { OK: 1, MAYBE: 0, NG: 0, NONE: 1 },
      people: [
        { name: 'ゆうき', answer: mine[date] || '', me: true },
        { name: 'たろう', answer: 'OK', me: false },
      ],
    })),
  };
}

/**
 * 回答画面を起動する。
 * respond(request) で GAS の応答を決める（request は送られた JSON）。'network' を返すと通信エラーにする
 */
async function openApp({ respond, inClient = true, loggedIn = true, initError = false, url } = {}) {
  const dom = new JSDOM(INDEX_HTML, {
    runScripts: 'outside-only',
    url: url || 'https://example.github.io/line-schedule-bot/?p=20261130',
  });
  const w = dom.window;
  const requests = [];
  const liffCalls = { closeWindow: 0, login: 0 };
  w.Element.prototype.scrollIntoView = function () { w.__scrolledTo = this; };
  w.APP_CONFIG = { LIFF_ID: 'test-liff', API_URL: 'https://script.google.com/macros/s/x/exec' };
  w.liff = {
    init: async () => { if (initError) throw new Error('init failed'); },
    isLoggedIn: () => loggedIn,
    isInClient: () => inClient,
    login: () => { liffCalls.login++; },
    getIDToken: () => 'id-token',
    closeWindow: () => { liffCalls.closeWindow++; },
  };
  w.fetch = async (u, opt) => {
    const body = JSON.parse(opt.body);
    requests.push({ url: u, headers: opt.headers, body });
    const res = respond ? respond(body) : { ok: true, me: { name: 'ゆうき' }, state: makeState() };
    if (res === 'network') throw new Error('Failed to fetch');
    const text = typeof res === 'string' ? res : JSON.stringify(res); // 文字列ならそのまま返す（JSON 以外の応答）
    return { status: 200, text: async () => text };
  };
  w.eval(APP_JS);
  await flush();

  const $ = sel => w.document.querySelector(sel);
  return {
    w, requests, liffCalls, $,
    $$: sel => Array.from(w.document.querySelectorAll(sel)),
    async click(sel) { $(sel).click(); await flush(); },
    text: sel => ($(sel) ? $(sel).textContent.replace(/\s+/g, ' ').trim() : null),
  };
}

const flush = () => new Promise(r => setTimeout(r, 0));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const btn = (date, answer) => `[data-date="${date}"][data-answer="${answer}"]`;

test('起動: IDトークンと投票ID（?p=）を付けて get を呼び、7日分と名前を表示する', async () => {
  const app = await openApp({ respond: () => ({ ok: true, me: { name: 'ゆうき' }, state: makeState({ mine: { '2026-11-30': 'OK' } }) }) });
  assert.equal(app.requests.length, 1);
  assert.deepEqual(app.requests[0].body, { action: 'get', idToken: 'id-token', p: '20261130' });
  assert.equal(app.requests[0].headers['Content-Type'], 'text/plain;charset=utf-8'); // プリフライトを避ける
  assert.equal(app.text('#pollLabel'), '11/30（月）〜12/6（日）');
  assert.equal(app.text('.bar'), 'ゆうき さん');
  assert.equal(app.$$('.card').length, 7);
  assert.ok(app.$(btn('2026-11-30', 'OK')).classList.contains('on')); // 送信済みの回答に色が付く
  assert.equal(app.$('#submitBar').hidden, false);
  assert.equal(app.$('#submitBtn').disabled, true); // 何も変えていなければ押せない
});

test('起動: LINEにログインしていなければ liff.login を呼び、APIは呼ばない', async () => {
  const app = await openApp({ loggedIn: false });
  assert.equal(app.liffCalls.login, 1);
  assert.equal(app.requests.length, 0);
});

test('起動: liff.init に失敗したらエラーを出し、送信ボタンは出さない', async () => {
  const app = await openApp({ initError: true });
  assert.match(app.text('.notice.error'), /LINEの準備に失敗しました/);
  assert.equal(app.$('#submitBar').hidden, true);
  assert.equal(app.requests.length, 0);
});

for (const [error, re] of [['auth', /LINEの確認に失敗しました/], ['not_member', /メンバーだけが回答できます/], ['no_poll', /投票が見つかりません/]]) {
  test(`起動: ${error} が返ったらエラーだけを表示し、回答できない`, async () => {
    const app = await openApp({ respond: () => ({ ok: false, error }) });
    assert.match(app.text('.notice.error'), re);
    assert.equal(app.$$('.card').length, 0);
    assert.equal(app.$('#submitBar').hidden, true);
  });
}

test('選択: ボタンを押すと選ぶだけ（送信しない）。未送信の印と件数が出る', async () => {
  const app = await openApp();
  await app.click(btn('2026-12-01', 'MAYBE'));
  await app.click(btn('2026-12-02', 'NG'));
  assert.equal(app.requests.length, 1); // get だけ
  assert.ok(app.$(btn('2026-12-01', 'MAYBE')).classList.contains('on'));
  assert.equal(app.$$('.badge').length, 2);
  assert.equal(app.text('#submitBtn'), '回答を送る（2日分）');
  assert.equal(app.$('#submitBtn').disabled, false);
});

test('選択: 送信済みと同じ回答に戻すと、未送信から外れる', async () => {
  const app = await openApp({ respond: () => ({ ok: true, me: { name: 'ゆうき' }, state: makeState({ mine: { '2026-11-30': 'OK' } }) }) });
  await app.click(btn('2026-11-30', 'NG'));
  assert.equal(app.text('#submitBtn'), '回答を送る（1日分）');
  await app.click(btn('2026-11-30', 'OK'));
  assert.equal(app.$$('.badge').length, 0);
  assert.equal(app.$('#submitBtn').disabled, true);
});

test('送信: 変更した日だけを submit で送り、完了画面を出して1秒後に LIFF を閉じる', async () => {
  const app = await openApp({
    respond: req => req.action === 'get'
      ? { ok: true, me: { name: 'ゆうき' }, state: makeState() }
      : { ok: true, saved: 2, me: { name: 'ゆうき' }, state: makeState({ mine: req.answers }) },
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click(btn('2026-12-03', 'NG'));
  await app.click('#submitBtn');

  assert.deepEqual(app.requests[1].body, {
    action: 'submit', idToken: 'id-token', p: '20261130', answers: { '2026-12-01': 'OK', '2026-12-03': 'NG' },
  });
  assert.match(app.text('.complete'), /回答を送りました 2日分を保存しました。この画面は自動で閉じます。/);
  assert.equal(app.$('#submitBar').hidden, true);
  assert.equal(app.liffCalls.closeWindow, 0);
  await sleep(1100);
  assert.equal(app.liffCalls.closeWindow, 1);
});

test('送信: LINEの外（ブラウザ）で開いたときは閉じずに「閉じて大丈夫です」と出す', async () => {
  const app = await openApp({
    inClient: false,
    respond: req => (req.action === 'get' ? { ok: true, me: { name: 'ゆうき' }, state: makeState() } : { ok: true, saved: 1, state: makeState() }),
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click('#submitBtn');
  assert.match(app.text('.complete'), /この画面は閉じて大丈夫です/);
  await sleep(1100);
  assert.equal(app.liffCalls.closeWindow, 0);
});

test('送信: 完了画面の「回答を見直す」で回答画面に戻れる', async () => {
  const app = await openApp({
    inClient: false,
    respond: req => (req.action === 'get' ? { ok: true, me: { name: 'ゆうき' }, state: makeState() } : { ok: true, saved: 1, state: makeState({ mine: req.answers }) }),
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click('#submitBtn');
  await app.click('[data-review]');
  assert.equal(app.$$('.card').length, 7);
  assert.ok(app.$(btn('2026-12-01', 'OK')).classList.contains('on'));
});

test('送信エラー: 選択を残し、上のお知らせへスクロールし、送信ボタンの上にも同じエラーを出す', async () => {
  const app = await openApp({
    respond: req => (req.action === 'get' ? { ok: true, me: { name: 'ゆうき' }, state: makeState() } : { ok: false, error: 'server', state: makeState() }),
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click('#submitBtn');
  assert.match(app.text('.notice.error'), /サーバーでエラーが起きました/);
  assert.equal(app.w.__scrolledTo, app.$('.notice.error'));
  assert.equal(app.$('#barError').hidden, false);
  assert.equal(app.text('#barError'), app.text('.notice.error'));
  assert.equal(app.text('#submitBtn'), '回答を送る（1日分）'); // もう一度押せる
});

test('送信エラー: 通信できなかったときも選択を残してエラーを出す', async () => {
  const app = await openApp({
    respond: req => (req.action === 'get' ? { ok: true, me: { name: 'ゆうき' }, state: makeState() } : 'network'),
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click('#submitBtn');
  assert.match(app.text('.notice.error'), /通信できませんでした/);
  assert.equal(app.text('#submitBtn'), '回答を送る（1日分）');
});

test('起動: GAS が JSON 以外（古いバージョンの "OK" など）を返したら、通信エラーと区別して表示する', async () => {
  const app = await openApp({ respond: () => 'OK' });
  assert.match(app.text('.notice.error'), /サーバーの応答を読み取れませんでした/);
  assert.equal(app.$('#submitBar').hidden, true);
});

test('送信エラー: 投票が終了していたら選択を消し、ボタンを押せなくする', async () => {
  const app = await openApp({
    respond: req => (req.action === 'get' ? { ok: true, me: { name: 'ゆうき' }, state: makeState() } : { ok: false, error: 'closed', state: makeState({ open: false }) }),
  });
  await app.click(btn('2026-12-01', 'OK'));
  await app.click('#submitBtn');
  assert.match(app.text('main'), /この投票は終了しています/);
  assert.equal(app.$$('.badge').length, 0);
  assert.equal(app.$('#submitBar').hidden, true);
  assert.ok(app.$$('.choice').every(b => b.disabled));
});

test('内訳: 人数のチップと、回答ごとにまとめた名前（自分は強調）を出す', async () => {
  const app = await openApp();
  const card = app.$$('.card')[0];
  const chips = Array.from(card.querySelectorAll('.chip')).map(c => c.textContent.trim());
  assert.deepEqual(chips, ['1', '0', '0', '未回答 1']);
  assert.ok(card.querySelector('.chip.MAYBE').classList.contains('zero')); // 0人は薄く
  const groups = Array.from(card.querySelectorAll('.group')).map(g => g.textContent.replace(/\s+/g, ' ').trim());
  assert.deepEqual(groups, ['参加たろう', '未回答ゆうき']);
  assert.equal(card.querySelector('.group .me').textContent, 'ゆうき');
});

test('表示: 名前に記号が入っていてもHTMLとして解釈しない', async () => {
  const state = makeState();
  state.days[0].people[1].name = '<img src=x onerror=alert(1)>';
  const app = await openApp({ respond: () => ({ ok: true, me: { name: '<b>悪</b>' }, state }) });
  assert.equal(app.$('.card img'), null);
  assert.equal(app.text('.bar'), '<b>悪</b> さん');
});
