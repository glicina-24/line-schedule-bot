// src/main.js（GAS）の単体テスト。実行: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas } = require('./helpers/gas');

const THU_20 = new Date('2026-11-26T20:00:00+09:00'); // 木曜20時（投票作成のトリガー）
const SUN_20 = new Date('2026-11-29T20:00:00+09:00'); // 日曜20時（集計のトリガー）
const PROPS = { CHANNEL_ACCESS_TOKEN: 'token', GROUP_ID: 'G1', LIFF_ID: '123-abc', LOGIN_CHANNEL_ID: '999' };

// 受付中の投票（11/30〜12/6）
const OPEN_POLL = ['20261130', '2026-11-30', '2026-12-06', 'OPEN', '2026-11-26 20:00:00', '', ''];
const MEMBERS = [
  ['U1', 'ゆうき', '2026-11-01 10:00:00', 'TRUE', ''],
  ['U2', 'たろう', '2026-11-02 10:00:00', 'TRUE', ''],
  ['U9', '抜けた人', '2026-11-03 10:00:00', 'FALSE', ''],
];

/**
 * LINE API の応答をまねる。
 * tokens: IDトークン → 検証結果、groupMembers: グループに今いる userId → 表示名
 */
function lineFetch({ tokens = {}, groupMembers = {} } = {}) {
  return (url, options) => {
    if (url.includes('/oauth2/v2.1/verify')) {
      const t = tokens[options.payload.id_token];
      return t ? { code: 200, body: JSON.stringify(t) } : { code: 400, body: '{"error":"invalid_request"}' };
    }
    const m = url.match(/\/group\/[^/]+\/member\/([^/]+)$/);
    if (m) {
      return groupMembers[m[1]]
        ? { code: 200, body: JSON.stringify({ displayName: groupMembers[m[1]] }) }
        : { code: 404, body: '{"message":"Not found"}' };
    }
    return { code: 200, body: '{}' };
  };
}

const TOKENS = {
  tokU1: { sub: 'U1', name: 'ゆうき' },
  tokNew: { sub: 'U3', name: 'はなこ' },
  tokOut: { sub: 'UX', name: '外の人' },
  tokLeft: { sub: 'U9', name: '抜けた人' },
};

function apiGas(extra = {}) {
  return createGas(Object.assign({
    now: THU_20,
    props: PROPS,
    sheets: { polls: [OPEN_POLL], members: MEMBERS },
    fetch: lineFetch({ tokens: TOKENS, groupMembers: { U1: 'ゆうき', U2: 'たろう', U3: 'はなこ' } }),
  }, extra));
}

// ===== 日付・文字列 =====
test('日付: addDays_ は月末・年末をまたいでも正しい', () => {
  const gas = createGas();
  assert.equal(gas.call('addDays_', '2026-11-30', 1), '2026-12-01');
  assert.equal(gas.call('addDays_', '2026-12-31', 1), '2027-01-01');
  assert.equal(gas.call('addDays_', '2027-03-01', -1), '2027-02-28');
});

test('日付: daysUntilNextMonday_ は「翌週の月曜」までの日数（月曜当日なら7日後）', () => {
  const gas = createGas();
  assert.equal(gas.call('daysUntilNextMonday_', '2026-11-27'), 3); // 金
  assert.equal(gas.call('daysUntilNextMonday_', '2026-11-29'), 1); // 日
  assert.equal(gas.call('daysUntilNextMonday_', '2026-11-30'), 7); // 月
});

test('日付: shortDate_ の表記', () => {
  const gas = createGas();
  assert.equal(gas.call('shortDate_', '2026-11-30'), '11/30（月）');
  assert.equal(gas.call('shortDate_', '2026-12-06'), '12/6（日）');
});

test('parseQuery_: postback の data を分解する', () => {
  const gas = createGas();
  assert.deepEqual(gas.call('parseQuery_', 'a=join&x=%E3%81%82'), { a: 'join', x: 'あ' });
  assert.deepEqual(gas.call('parseQuery_', ''), {});
});

// ===== 集計（Flex） =====
/** Flex の部品の中の text を、出てくる順に集める */
function flexTexts(node) {
  if (!node || typeof node !== 'object') return [];
  const own = node.type === 'text' ? [node.text] : [];
  return own.concat(...(node.contents || []).map(flexTexts));
}
const SUMMARY_POLL = { poll_id: '20261130', start_date: '2026-11-30', end_date: '2026-12-06' };
const SUMMARY_MEMBERS = [{ user_id: 'U1', display_name: 'ゆうき' }, { user_id: 'U2', display_name: 'たろう' }];

test('集計: 有力候補日（○+△が多い順→○が多い順→日付順、0件の日は除外）と回答済みの人数', () => {
  const gas = createGas({ props: PROPS });
  const members = SUMMARY_MEMBERS.concat({ user_id: 'U3', display_name: 'はなこ' }); // はなこは未回答
  const votes = [
    { date: '2026-11-30', user_id: 'U1', answer: 'OK' },
    { date: '2026-11-30', user_id: 'U2', answer: 'MAYBE' },
    { date: '2026-12-01', user_id: 'U1', answer: 'OK' },
    { date: '2026-12-01', user_id: 'U2', answer: 'OK' },
    { date: '2026-12-02', user_id: 'U1', answer: 'NG' },
    { date: '2026-12-03', user_id: 'U1', answer: 'MAYBE' },
  ];
  const msg = gas.call('buildSummaryMessage_', SUMMARY_POLL, members, votes);
  assert.equal(msg.type, 'flex');
  // 12/1（○2）→ 11/30（○1 △1）→ 12/3（△1）。12/2 は ○+△ が0なので入らない
  assert.equal(msg.altText, '【途中集計】11/30（月）〜12/6（日） 有力候補: 12/1（火）○2△0、11/30（月）○1△1、12/3（木）○0△1');
  assert.deepEqual(flexTexts(msg.contents.header), ['途中集計', '11/30（月）〜12/6（日）']);
  assert.deepEqual(flexTexts(msg.contents.body), [
    '有力候補日',
    '1', '12/1（火）', '○ 2', '△ 0',
    '2', '11/30（月）', '○ 1', '△ 1',
    '3', '12/3（木）', '○ 0', '△ 1',
    '回答済み 2 / 3人 ・ 次の投票まで変更できます',
  ]);
  // 候補の行の間に区切り線
  assert.equal(msg.contents.body.contents.filter(c => c.type === 'separator').length, 2);

  const button = msg.contents.footer.contents[0];
  assert.equal(button.action.label, '回答・内訳を見る');
  assert.equal(button.action.uri, 'https://liff.line.me/123-abc?p=20261130');
});

test('集計: ○・△ が1件もなければその旨を出す', () => {
  const gas = createGas({ props: PROPS });
  const msg = gas.call('buildSummaryMessage_', SUMMARY_POLL, SUMMARY_MEMBERS, [{ date: '2026-11-30', user_id: 'U1', answer: 'NG' }]);
  assert.match(msg.altText, /○・△の回答はまだありません$/);
  assert.deepEqual(flexTexts(msg.contents.body), ['有力候補日', '○・△の回答はまだありません', '回答済み 1 / 2人 ・ 次の投票まで変更できます']);
});

// ===== 回答の保存 =====
test('saveVotes_: 新しい日は追加、同じ日は上書き（行は増えない）', () => {
  const gas = apiGas();
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', { '2026-11-30': 'OK', '2026-12-01': 'NG' }), 2);
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', { '2026-11-30': 'MAYBE' }), 1);
  const votes = gas.rows('votes');
  assert.equal(votes.length, 2);
  assert.equal(votes.find(v => v.date === '2026-11-30').answer, 'MAYBE');
  assert.equal(votes.find(v => v.date === '2026-12-01').answer, 'NG');
});

test('saveVotes_: おかしな値が1件でもあれば何も保存しない', () => {
  const gas = apiGas();
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', { '2026-11-30': 'OK', '2026-12-01': 'YES' }), 'bad_request');
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', { '2026-11-30': 'OK', '2026-12-07': 'OK' }), 'bad_request'); // 期間外
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', {}), 'bad_request');
  assert.equal(gas.rows('votes').length, 0);
});

test('saveVotes_: 終了した投票や存在しない投票には保存しない', () => {
  const closed = OPEN_POLL.slice(); closed[3] = 'CLOSED';
  const gas = apiGas({ sheets: { polls: [closed], members: MEMBERS } });
  assert.equal(gas.call('saveVotes_', 'U1', '20261130', { '2026-11-30': 'OK' }), 'closed');
  assert.equal(gas.call('saveVotes_', 'U1', '29991231', { '2026-11-30': 'OK' }), 'closed');
  assert.equal(gas.rows('votes').length, 0);
});

// ===== 回答画面のAPI（handleApi_） =====
test('API: IDトークンがない・検証に失敗したら auth', () => {
  const gas = apiGas();
  assert.deepEqual(gas.call('handleApi_', { action: 'get' }), { ok: false, error: 'auth' });
  assert.deepEqual(gas.call('handleApi_', { action: 'get', idToken: 'bad' }), { ok: false, error: 'auth' });
});

test('API: IDトークンの検証には LOGIN_CHANNEL_ID を使い、同じトークンは10分キャッシュする', () => {
  const gas = apiGas();
  gas.call('handleApi_', { action: 'get', idToken: 'tokU1' });
  gas.call('handleApi_', { action: 'get', idToken: 'tokU1' });
  const verify = gas.fetchLog.filter(f => f.url.includes('/verify'));
  assert.equal(verify.length, 1);
  assert.deepEqual(verify[0].payload, { id_token: 'tokU1', client_id: '999' });
});

test('API get: 登録済みメンバーは名前と7日分の状況を受け取る', () => {
  const gas = apiGas({ sheets: { polls: [OPEN_POLL], members: MEMBERS, votes: [['20261130', 'U2', '2026-11-30', 'OK', '', '']] } });
  const res = gas.call('handleApi_', { action: 'get', idToken: 'tokU1', p: '20261130' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.me, { name: 'ゆうき' });
  assert.equal(res.state.poll.label, '11/30（月）〜12/6（日）');
  assert.equal(res.state.poll.open, true);
  assert.equal(res.state.days.length, 7);
  const mon = res.state.days[0];
  assert.deepEqual(mon.count, { OK: 1, MAYBE: 0, NG: 0, NONE: 1 });
  // 退出した人（active FALSE）は一覧に出ない
  assert.deepEqual(mon.people.map(p => p.name), ['ゆうき', 'たろう']);
  assert.deepEqual(mon.people.map(p => p.me), [true, false]);
});

test('API get: p がなければ受付中の投票を返す。投票がなければ no_poll', () => {
  const gas = apiGas();
  assert.equal(gas.call('handleApi_', { action: 'get', idToken: 'tokU1' }).state.poll.id, '20261130');
  assert.equal(gas.call('handleApi_', { action: 'get', idToken: 'tokU1', p: '29991231' }).error, 'no_poll');
});

test('API: グループにいる未登録の人は、開いた時点でメンバー登録される', () => {
  const gas = apiGas();
  const res = gas.call('handleApi_', { action: 'get', idToken: 'tokNew' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.me, { name: 'はなこ' });
  const m = gas.rows('members').find(r => r.user_id === 'U3');
  assert.equal(m.display_name, 'はなこ');
  assert.equal(m.active, 'TRUE');
});

test('API: グループにいない人・退出した人は not_member（登録もしない）', () => {
  const gas = apiGas();
  assert.deepEqual(gas.call('handleApi_', { action: 'get', idToken: 'tokOut' }), { ok: false, error: 'not_member' });
  assert.deepEqual(gas.call('handleApi_', { action: 'get', idToken: 'tokLeft' }), { ok: false, error: 'not_member' });
  assert.equal(gas.rows('members').some(r => r.user_id === 'UX'), false);
  assert.equal(gas.rows('members').find(r => r.user_id === 'U9').active, 'FALSE');
});

test('API submit: 本人の userId で保存し、保存件数と最新の状況を返す', () => {
  const gas = apiGas();
  const res = gas.call('handleApi_', {
    action: 'submit', idToken: 'tokU1', p: '20261130', answers: { '2026-11-30': 'OK', '2026-12-02': 'NG' },
  });
  assert.equal(res.ok, true);
  assert.equal(res.saved, 2);
  assert.equal(res.state.days[0].mine, 'OK');
  assert.equal(res.state.days[2].mine, 'NG');
  assert.deepEqual(gas.rows('votes').map(v => [v.user_id, v.date, v.answer]),
    [['U1', '2026-11-30', 'OK'], ['U1', '2026-12-02', 'NG']]);
});

test('API submit: 保存できなかったときはエラーと今の状況を返す', () => {
  const gas = apiGas();
  const res = gas.call('handleApi_', { action: 'submit', idToken: 'tokU1', p: '20261130', answers: { '2026-11-30': 'X' } });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'bad_request');
  assert.ok(res.state);
});

test('API: 知らない action は bad_request', () => {
  const gas = apiGas();
  assert.equal(gas.call('handleApi_', { action: 'delete', idToken: 'tokU1' }).error, 'bad_request');
});

// ===== doPost（Webhook と API の振り分け） =====
function post(gas, body) {
  return gas.call('doPost', { postData: { contents: JSON.stringify(body) } });
}

test('doPost: action があれば API として JSON を返す', () => {
  const gas = apiGas();
  const out = post(gas, { action: 'get', idToken: 'tokU1' });
  assert.equal(out.mime, 'json');
  assert.equal(JSON.parse(out.text).ok, true);
});

test('doPost: 壊れた本文には OK だけ返す', () => {
  const gas = apiGas();
  assert.equal(gas.call('doPost', { postData: { contents: '{' } }).text, 'OK');
});

test('Webhook: GROUP_ID が未設定なら最初に届いたグループを保存する', () => {
  const gas = apiGas({ props: Object.assign({}, PROPS, { GROUP_ID: undefined }) });
  delete gas.props.GROUP_ID;
  post(gas, { events: [{ type: 'message', source: { type: 'group', groupId: 'G7', userId: 'U1' } }] });
  assert.equal(gas.props.GROUP_ID, 'G7');
});

test('Webhook: ほかのグループや個人チャットからのイベントは無視する', () => {
  const gas = apiGas();
  post(gas, { events: [
    { type: 'memberLeft', source: { type: 'group', groupId: 'G_OTHER' }, left: { members: [{ type: 'user', userId: 'U1' }] } },
    { type: 'postback', source: { type: 'user', userId: 'U5' }, postback: { data: 'a=join' }, replyToken: 'r' },
  ] });
  assert.equal(gas.rows('members').find(r => r.user_id === 'U1').active, 'TRUE');
  assert.equal(gas.linePosts('reply').length, 0);
});

test('Webhook: 参加ボタンでメンバー登録し、reply で知らせる', () => {
  const gas = apiGas();
  post(gas, { events: [{ type: 'postback', source: { type: 'group', groupId: 'G1', userId: 'U3' }, postback: { data: 'a=join' }, replyToken: 'r1' }] });
  assert.equal(gas.rows('members').find(r => r.user_id === 'U3').display_name, 'はなこ');
  assert.deepEqual(gas.linePosts('reply'), [{ replyToken: 'r1', messages: [{ type: 'text', text: 'はなこさんを登録しました。' }] }]);
});

test('Webhook: グループ参加で登録、退出で active を FALSE にする。戻ってきたら TRUE に戻し登録日時は変えない', () => {
  const gas = apiGas();
  const ev = (type, key, userId) => ({ type, source: { type: 'group', groupId: 'G1' }, [key]: { members: [{ type: 'user', userId }] } });
  post(gas, { events: [ev('memberJoined', 'joined', 'U3')] });
  const registeredAt = gas.rows('members').find(r => r.user_id === 'U3').registered_at;
  post(gas, { events: [ev('memberLeft', 'left', 'U3')] });
  assert.equal(gas.rows('members').find(r => r.user_id === 'U3').active, 'FALSE');
  post(gas, { events: [ev('memberJoined', 'joined', 'U3')] });
  const m = gas.rows('members').find(r => r.user_id === 'U3');
  assert.equal(m.active, 'TRUE');
  assert.equal(m.registered_at, registeredAt);
});

// ===== 木曜: 投票作成 =====
test('木曜: 翌週月〜日の投票を作り、前回を終了し、終了通知と投票を1回の push で送る', () => {
  const prev = ['20261123', '2026-11-23', '2026-11-29', 'OPEN', '', '', ''];
  const gas = apiGas({ sheets: { polls: [prev], members: MEMBERS } });
  gas.call('createWeeklyPoll');

  const polls = gas.rows('polls');
  assert.equal(polls[0].status, 'CLOSED');
  assert.equal(polls[0].closed_at, '2026-11-26 20:00:00');
  assert.deepEqual([polls[1].poll_id, polls[1].start_date, polls[1].end_date, polls[1].status],
    ['20261130', '2026-11-30', '2026-12-06', 'OPEN']);

  const pushes = gas.linePosts('push');
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].to, 'G1');
  const [notice, poll] = pushes[0].messages;
  assert.equal(notice.text, '前回（11/23（月）〜11/29（日））の投票は終了しました。ご協力ありがとうございました！');
  assert.equal(poll.type, 'flex');
  assert.equal(poll.contents.footer.contents[0].action.uri, 'https://liff.line.me/123-abc?p=20261130');
});

test('木曜: 同じ週の投票が作成済みなら何もしない（トリガーの二重実行対策）', () => {
  const gas = apiGas({ sheets: { polls: [], members: MEMBERS } });
  gas.call('createWeeklyPoll');
  gas.call('createWeeklyPoll');
  assert.equal(gas.rows('polls').length, 1);
  assert.equal(gas.linePosts('push').length, 1);
});

test('木曜: LIFF_ID が未設定なら、シートを変える前にエラーで止まる', () => {
  const gas = apiGas({ props: Object.assign({}, PROPS, { LIFF_ID: '' }), sheets: { polls: [OPEN_POLL], members: MEMBERS } });
  assert.throws(() => gas.call('createWeeklyPoll'), /LIFF_ID/);
  assert.equal(gas.rows('polls').length, 1);
  assert.equal(gas.rows('polls')[0].status, 'OPEN');
  assert.equal(gas.linePosts('push').length, 0);
});

// ===== トリガー =====
test('setupTriggers: 木曜20時の投票作成と日曜20時の集計を作り直す（古いものは消し、ほかのトリガーは残す）', () => {
  const gas = createGas({ triggers: ['createWeeklyPoll', 'postWeeklySummary', 'otherJob'] });
  gas.call('setupTriggers');
  assert.deepEqual(gas.triggers.map(t => ({ ...t })), [
    { handler: 'otherJob' },
    { handler: 'createWeeklyPoll', weekDay: 'THURSDAY', hour: 20, tz: 'Asia/Tokyo' },
    { handler: 'postWeeklySummary', weekDay: 'SUNDAY', hour: 20, tz: 'Asia/Tokyo' },
  ]);
});

// ===== 日曜: 集計 =====
test('日曜: 受付中の投票を集計して push し、summarized_at を入れる。同じ日の2回目は送らない', () => {
  const gas = apiGas({ now: SUN_20, sheets: { polls: [OPEN_POLL], members: MEMBERS, votes: [['20261130', 'U1', '2026-11-30', 'OK', '', '']] } });
  gas.call('postWeeklySummary');
  gas.call('postWeeklySummary');
  const pushes = gas.linePosts('push');
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].messages.length, 1);
  assert.equal(pushes[0].messages[0].type, 'flex');
  assert.match(pushes[0].messages[0].altText, /^【途中集計】11\/30（月）〜12\/6（日） 有力候補: 11\/30（月）○1△0$/);
  assert.equal(gas.rows('polls')[0].summarized_at, '2026-11-29 20:00:00');
  assert.equal(gas.rows('polls')[0].status, 'OPEN'); // 集計しても受付は続く
});

test('repostSummary: 同じ日に集計済みでも投稿し直し、summarized_at を更新する', () => {
  const gas = apiGas({ now: SUN_20, sheets: { polls: [OPEN_POLL], members: MEMBERS, votes: [['20261130', 'U1', '2026-11-30', 'OK', '', '']] } });
  gas.call('postWeeklySummary');
  gas.call('repostSummary');
  const pushes = gas.linePosts('push');
  assert.equal(pushes.length, 2);
  assert.equal(pushes[1].messages[0].type, 'flex');
  assert.equal(gas.rows('polls')[0].summarized_at, '2026-11-29 20:00:00');
  assert.equal(gas.rows('polls')[0].status, 'OPEN');
});

test('repostSummary: 受付中の投票がなければエラーにする', () => {
  const gas = apiGas({ now: SUN_20, sheets: { polls: [], members: MEMBERS } });
  assert.throws(() => gas.call('repostSummary'), /受付中の投票がありません/);
  assert.equal(gas.linePosts('push').length, 0);
});

test('日曜: 受付中の投票がなければ何もしない', () => {
  const gas = apiGas({ now: SUN_20, sheets: { polls: [], members: MEMBERS } });
  gas.call('postWeeklySummary');
  assert.equal(gas.linePosts('push').length, 0);
});
