/**
 * LINE日程調整Bot（GAS + スプレッドシート + LINE Messaging API）
 *
 * 入口
 *   - createWeeklyPoll   : 毎週金曜20時（トリガー）翌週月〜日の投票を作成し、前回を終了
 *   - postWeeklySummary  : 毎週日曜20時（トリガー）受付中の投票を集計して投稿
 *   - doPost             : ① LINE Webhook（参加ボタン / グループ参加・退出）
 *                          ② 回答画面（GitHub Pages の LIFF）からのAPI（action: get / submit）
 *
 * 初回だけ手動で実行するもの
 *   - setupSheets        : polls / members / votes シートを作る
 *   - setupTriggers      : 金曜・日曜のトリガーを作る
 *   - postJoinButton     : 「参加」ボタン付きの案内を投稿する（push 1回）
 *
 * 予備（手動実行）
 *   - repostCurrentPoll  : 受付中の投票を投稿し直す（金曜の push が失敗したとき）
 *   - testSummaryLog     : 集計文をログに出すだけ（送信しない）
 *
 * スクリプトプロパティ
 *   CHANNEL_ACCESS_TOKEN（必須） / GROUP_ID（未設定なら最初に届いたグループのIDを自動保存）
 *   LIFF_ID（必須。回答画面のLIFF ID） / LOGIN_CHANNEL_ID（必須。LIFFを作ったLINEログインチャネルのチャネルID）
 *   SPREADSHEET_ID（スプレッドシートに紐づかないスクリプトの場合のみ）
 */

// ===== 設定 =====
const TZ = 'Asia/Tokyo';
const SHEET = { POLLS: 'polls', MEMBERS: 'members', VOTES: 'votes' };
const HEADERS = {
  polls: ['poll_id', 'start_date', 'end_date', 'status', 'created_at', 'closed_at', 'summarized_at'],
  members: ['user_id', 'display_name', 'registered_at', 'active', 'updated_at'],
  votes: ['poll_id', 'user_id', 'date', 'answer', 'answered_at', 'updated_at'],
};
const ANSWERS = { OK: '⭕️', MAYBE: '△', NG: '❌' };
const ANSWER_ORDER = ['OK', 'MAYBE', 'NG'];
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const CANDIDATE_COUNT = 3;
const MSG = {
  CLOSED_NOTICE: (from, to) => `前回（${from}〜${to}）の投票は終了しました。ご協力ありがとうございました！`,
  JOINED_REPLY: name => `${name}さんを登録しました。`,
};
const LINE_API = 'https://api.line.me/v2/bot';
const MAX_TEXT = 4800; // LINEのテキスト上限5,000文字に余裕を持たせる

// ===== 回答画面（LIFF）API =====
/**
 * doPost から呼ぶ。画面は Content-Type: text/plain で JSON を送ってくる（CORSのプリフライトを避けるため）。
 * リクエスト: { action: 'get' | 'submit', idToken, p?(投票ID), answers?({日付: OK/MAYBE/NG}) }
 * レスポンス: { ok, error?, me?: {name}, saved?, state? }
 *   error: 'auth' | 'not_member' | 'no_poll' | 'closed' | 'bad_request' | 'server'
 */
function handleApi_(req) {
  try {
    const me = verifyIdToken_(req.idToken);
    if (!me) return { ok: false, error: 'auth' };
    const name = ensureMember_(me);
    if (!name) return { ok: false, error: 'not_member' };

    const poll = req.p ? findPoll_(String(req.p)) : findOpenPoll_();
    if (!poll) return { ok: false, error: 'no_poll', me: { name: name } };

    if (req.action === 'get') {
      return { ok: true, me: { name: name }, state: buildState_(poll.poll_id, me.userId) };
    }
    if (req.action === 'submit') {
      const result = saveVotes_(me.userId, poll.poll_id, req.answers || {});
      const state = buildState_(poll.poll_id, me.userId);
      if (typeof result === 'string') return { ok: false, error: result, me: { name: name }, state: state };
      return { ok: true, saved: result, me: { name: name }, state: state };
    }
    return { ok: false, error: 'bad_request' };
  } catch (err) {
    console.error('api failed', err && err.stack);
    return { ok: false, error: 'server' };
  }
}

/**
 * 回答できる人かを確かめ、表示名を返す（だめなら null）。
 * 登録済みで active ならそのまま。未登録・退出済みの人は、Botのいるグループに今いる場合だけ登録する
 * （LIFFのリンクがグループの外に出ても、外の人は回答できない）。
 */
function ensureMember_(me) {
  const member = findMember_(me.userId);
  if (member && String(member.active).toUpperCase() === 'TRUE') return member.display_name;
  const groupId = prop_('GROUP_ID');
  const profile = groupId ? lineFetch_('get', `/group/${groupId}/member/${me.userId}`) : null;
  if (!profile) return null; // グループにいない
  return registerMemberWithName_(me.userId, profile.displayName || me.name);
}

/** LIFFのIDトークンをLINEで検証し、本人の userId と名前を返す（失敗なら null） */
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(idToken)));
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: { id_token: String(idToken), client_id: prop_('LOGIN_CHANNEL_ID') },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    console.warn('IDトークン検証失敗: ' + res.getContentText());
    return null;
  }
  const body = JSON.parse(res.getContentText());
  const me = { userId: body.sub, name: body.name || '不明' };
  cache.put(key, JSON.stringify(me), 600); // 10分キャッシュして2回目以降を速くする
  return me;
}

/** 回答画面（LIFF）のURL。LIFF_ID がなければ投稿させずに止める */
function liffUrl_() {
  const id = String(prop_('LIFF_ID') || '').trim();
  if (!id) throw new Error('スクリプトプロパティ LIFF_ID が未設定です。');
  return `https://liff.line.me/${id}`;
}

function pollUrl_(pollId) {
  return `${liffUrl_()}?p=${pollId}`;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 回答をまとめて保存する。成功なら保存した件数、失敗ならエラーコード（文字列）を返す。
 * 1件でもおかしな値があれば、何も保存しない。
 */
function saveVotes_(userId, pollId, answers) {
  const dates = Object.keys(answers);
  if (!dates.length || dates.length > 7) return 'bad_request';
  if (dates.some(d => ANSWER_ORDER.indexOf(String(answers[d])) < 0)) return 'bad_request';

  return withLock_(() => {
    const poll = findPoll_(pollId); // ロック内で受付中かを確認
    if (!poll || poll.status !== 'OPEN') return 'closed';
    const outOfRange = dates.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || d < poll.start_date || d > poll.end_date);
    if (outOfRange) return 'bad_request';

    const sheet = sheet_(SHEET.VOTES);
    const now = nowStr_();
    const mine = readRows_(sheet, HEADERS.votes).filter(r => r.poll_id === pollId && r.user_id === userId);
    dates.forEach(date => {
      const answer = String(answers[date]);
      const hit = mine.find(r => r.date === date);
      if (hit) {
        if (hit.answer !== answer) writeCells_(sheet, hit._row, HEADERS.votes, { answer: answer, updated_at: now });
      } else {
        appendRow_(sheet, HEADERS.votes, {
          poll_id: pollId, user_id: userId, date: date, answer: answer, answered_at: now, updated_at: now,
        });
      }
    });
    return dates.length;
  });
}

/** 画面表示用のデータ: 投票の情報、自分の回答、日付ごとの全員の回答と人数 */
function buildState_(pollId, userId) {
  const poll = findPoll_(pollId);
  const members = activeMembers_();
  const votes = readRows_(sheet_(SHEET.VOTES), HEADERS.votes).filter(v => v.poll_id === pollId);
  const answerOf = {};
  votes.forEach(v => { answerOf[v.date + '|' + v.user_id] = v.answer; });

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays_(poll.start_date, i);
    const count = { OK: 0, MAYBE: 0, NG: 0, NONE: 0 };
    const people = members.map(m => {
      const a = ANSWERS[answerOf[d + '|' + m.user_id]] ? answerOf[d + '|' + m.user_id] : '';
      count[a || 'NONE']++;
      return { name: m.display_name, answer: a, me: m.user_id === userId };
    });
    const mine = userId && ANSWERS[answerOf[d + '|' + userId]] ? answerOf[d + '|' + userId] : '';
    days.push({ date: d, label: shortDate_(d), mine: mine, count: count, people: people });
  }
  return {
    poll: { id: poll.poll_id, label: `${shortDate_(poll.start_date)}〜${shortDate_(poll.end_date)}`, open: poll.status === 'OPEN' },
    days: days,
  };
}

// ===== Webhook =====
function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return ok_();
  }
  if (body.action) return json_(handleApi_(body)); // 回答画面（LIFF）から
  (body.events || []).forEach(ev => {
    try {
      handleEvent_(ev);
    } catch (err) {
      console.error('event failed', JSON.stringify(ev), err && err.stack);
    }
  });
  return ok_();
}

function ok_() {
  return ContentService.createTextOutput('OK');
}

function handleEvent_(ev) {
  const src = ev.source || {};
  if (src.type !== 'group') return;

  const props = PropertiesService.getScriptProperties();
  const groupId = props.getProperty('GROUP_ID');
  if (!groupId) {
    // 初回: 最初に届いたグループを投稿先として保存する
    props.setProperty('GROUP_ID', src.groupId);
    console.log('GROUP_ID を保存しました: ' + src.groupId);
  } else if (groupId !== src.groupId) {
    return; // 対象外のグループは無視（署名検証の代わり）
  }

  switch (ev.type) {
    case 'postback':
      handlePostback_(ev);
      break;
    case 'memberJoined':
      ((ev.joined && ev.joined.members) || []).forEach(m => {
        if (m.type === 'user') registerMember_(m.userId);
      });
      break;
    case 'memberLeft':
      ((ev.left && ev.left.members) || []).forEach(m => {
        if (m.type === 'user') deactivateMember_(m.userId);
      });
      break;
  }
}

function handlePostback_(ev) {
  const data = parseQuery_(ev.postback && ev.postback.data);
  const userId = ev.source.userId;
  if (!userId) return;

  if (data.a === 'join') {
    const name = registerMember_(userId);
    reply_(ev.replyToken, [{ type: 'text', text: MSG.JOINED_REPLY(name) }]);
  }
}

// ===== メンバー =====
function registerMember_(userId) {
  return registerMemberWithName_(userId, fetchDisplayName_(userId));
}

function registerMemberWithName_(userId, name) {
  withLock_(() => {
    const sheet = sheet_(SHEET.MEMBERS);
    const hit = readRows_(sheet, HEADERS.members).find(r => r.user_id === userId);
    const now = nowStr_();
    if (hit) {
      const patch = { active: 'TRUE', updated_at: now };
      if (name !== '不明') patch.display_name = name;
      writeCells_(sheet, hit._row, HEADERS.members, patch);
    } else {
      appendRow_(sheet, HEADERS.members, {
        user_id: userId, display_name: name, registered_at: now, active: 'TRUE', updated_at: now,
      });
    }
  });
  return name;
}

function deactivateMember_(userId) {
  withLock_(() => {
    const sheet = sheet_(SHEET.MEMBERS);
    const hit = readRows_(sheet, HEADERS.members).find(r => r.user_id === userId);
    if (hit) writeCells_(sheet, hit._row, HEADERS.members, { active: 'FALSE', updated_at: nowStr_() });
  });
}

function activeMembers_() {
  return readRows_(sheet_(SHEET.MEMBERS), HEADERS.members)
    .filter(m => String(m.active).toUpperCase() === 'TRUE')
    .sort((a, b) => (a.registered_at < b.registered_at ? -1 : a.registered_at > b.registered_at ? 1 : a._row - b._row));
}

function findMember_(userId) {
  return readRows_(sheet_(SHEET.MEMBERS), HEADERS.members).find(r => r.user_id === userId) || null;
}

function findOpenPoll_() {
  return readRows_(sheet_(SHEET.POLLS), HEADERS.polls).find(r => r.status === 'OPEN') || null;
}

function fetchDisplayName_(userId) {
  const groupId = prop_('GROUP_ID');
  const res = lineFetch_('get', `/group/${groupId}/member/${userId}`);
  if (res && res.displayName) return res.displayName;
  return '不明';
}

// ===== 金曜: 投票作成 =====
function createWeeklyPoll() {
  liffUrl_(); // LIFF_ID の設定ミスなら、シートを変える前に止める
  const today = todayStr_();
  const start = addDays_(today, daysUntilNextMonday_(today));
  const end = addDays_(start, 6);
  const pollId = start.replace(/-/g, '');

  let previous = null;
  let created = false;
  withLock_(() => {
    const sheet = sheet_(SHEET.POLLS);
    const rows = readRows_(sheet, HEADERS.polls);
    if (rows.some(r => r.poll_id === pollId)) {
      console.log('作成済みのためスキップ: ' + pollId);
      return;
    }
    const now = nowStr_();
    rows.filter(r => r.status === 'OPEN').forEach(r => {
      writeCells_(sheet, r._row, HEADERS.polls, { status: 'CLOSED', closed_at: now });
      previous = r;
    });
    appendRow_(sheet, HEADERS.polls, {
      poll_id: pollId, start_date: start, end_date: end, status: 'OPEN', created_at: now, closed_at: '', summarized_at: '',
    });
    created = true;
  });
  if (!created) return;

  const messages = [];
  if (previous) {
    messages.push({ type: 'text', text: MSG.CLOSED_NOTICE(shortDate_(previous.start_date), shortDate_(previous.end_date)) });
  }
  messages.push(buildPollMessage_(pollId, start));
  push_(messages); // 終了通知と新しい投票を1回の push で送る
}

function repostCurrentPoll() {
  const poll = findOpenPoll_();
  if (!poll) throw new Error('受付中の投票がありません');
  push_([buildPollMessage_(poll.poll_id, poll.start_date)]);
}

function buildPollMessage_(pollId, start) {
  const end = addDays_(start, 6);
  const title = `${shortDate_(start)}〜${shortDate_(end)}`;
  return {
    type: 'flex',
    altText: `来週の日程調整（${title}）`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          { type: 'text', text: '来週の日程調整', weight: 'bold', size: 'lg' },
          { type: 'text', text: title, size: 'md' },
          { type: 'text', text: '「回答する」から各日の ○ / △ / × を選び、「回答を送る」を押してください。何度でも変更できます。', size: 'sm', color: '#666666', wrap: true, margin: 'md' },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'button', style: 'primary', color: '#06C755', action: { type: 'uri', label: '回答する', uri: pollUrl_(pollId) } }],
      },
    },
  };
}

// ===== 日曜: 集計 =====
function postWeeklySummary() {
  const texts = buildSummaryForOpenPoll_();
  if (!texts) return;
  push_(texts.map(t => ({ type: 'text', text: t })));
  withLock_(() => {
    const sheet = sheet_(SHEET.POLLS);
    const poll = readRows_(sheet, HEADERS.polls).find(r => r.status === 'OPEN');
    if (poll) writeCells_(sheet, poll._row, HEADERS.polls, { summarized_at: nowStr_() });
  });
}

function testSummaryLog() {
  const texts = buildSummaryForOpenPoll_(true);
  console.log(texts ? texts.join('\n\n----- 分割 -----\n\n') : '受付中の投票がありません');
}

function buildSummaryForOpenPoll_(ignoreDuplicate) {
  const poll = findOpenPoll_();
  if (!poll) {
    console.log('受付中の投票がないため集計しません');
    return null;
  }
  if (!ignoreDuplicate && String(poll.summarized_at).slice(0, 10) === todayStr_()) {
    console.log('本日集計済みのためスキップ');
    return null;
  }
  const members = activeMembers_();
  const votes = readRows_(sheet_(SHEET.VOTES), HEADERS.votes).filter(v => v.poll_id === poll.poll_id);
  return buildSummaryTexts_(poll, members, votes);
}

/** 集計文を作る（シートに触らない純粋な関数） */
function buildSummaryTexts_(poll, members, votes) {
  const answerOf = {};
  votes.forEach(v => { answerOf[v.date + '|' + v.user_id] = v.answer; });

  const blocks = [];
  const stats = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays_(poll.start_date, i);
    const count = { OK: 0, MAYBE: 0, NG: 0, NONE: 0 };
    const lines = [`■${longDate_(d)}`];
    members.forEach(m => {
      const a = answerOf[d + '|' + m.user_id];
      if (ANSWERS[a]) {
        count[a]++;
        lines.push(`${m.display_name}さん ${ANSWERS[a]}`);
      } else {
        count.NONE++;
        lines.push(`${m.display_name}さん 未回答`);
      }
    });
    lines.push(`集計　⭕️：${count.OK}人　△：${count.MAYBE}人　❌：${count.NG}人　未回答：${count.NONE}人`);
    blocks.push(lines.join('\n'));
    stats.push({ date: d, ok: count.OK, maybe: count.MAYBE });
  }

  // 有力候補日: ⭕️+△ の合計が多い順、同数なら ⭕️ が多い順、さらに同数なら日付順
  const ranked = stats
    .filter(s => s.ok + s.maybe > 0)
    .sort((a, b) => (b.ok + b.maybe) - (a.ok + a.maybe) || b.ok - a.ok || (a.date < b.date ? -1 : 1))
    .slice(0, CANDIDATE_COUNT);
  const candidate = ['【有力候補日】'].concat(
    ranked.length
      ? ranked.map((s, i) => `${i + 1}. ${longDate_(s.date)}　⭕️${s.ok}人 △${s.maybe}人`)
      : ['⭕️・△の回答がまだありません']
  ).join('\n');

  const header = `【集計】${shortDate_(poll.start_date)}〜${shortDate_(poll.end_date)}\n（次の投票が作成されるまで回答・変更できます）\n回答・変更: ${pollUrl_(poll.poll_id)}`;
  return packTexts_([header].concat(blocks, [candidate]));
}

/** 段落を5,000文字以内のメッセージに詰める（1回の push は最大5通） */
function packTexts_(paragraphs) {
  const out = [];
  let cur = '';
  paragraphs.forEach(p => {
    const next = cur ? cur + '\n\n' + p : p;
    if (next.length > MAX_TEXT && cur) {
      out.push(cur);
      cur = p;
    } else {
      cur = next;
    }
  });
  if (cur) out.push(cur);
  if (out.length > 5) {
    console.warn('集計文が長すぎるため5通目以降を切り詰めます');
    return out.slice(0, 5);
  }
  return out;
}

// ===== 導入時 =====
function postJoinButton() {
  push_([{
    type: 'flex',
    altText: '日程調整Botへの参加登録',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          { type: 'text', text: '日程調整Botを始めます', weight: 'bold', size: 'md' },
          { type: 'text', text: '集計に名前を載せるため、全員一度だけ「参加する」を押してください。', size: 'sm', wrap: true },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{ type: 'button', style: 'primary', action: { type: 'postback', label: '参加する', data: 'a=join' } }],
      },
    },
  }]);
}

function setupSheets() {
  const ss = spreadsheet_();
  Object.keys(HEADERS).forEach(name => {
    let sheet = ss.getSheetByName(name);
    if (sheet) {
      const header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(String);
      if (header.slice(0, HEADERS[name].length).join(',') === HEADERS[name].join(',')) return; // 作成済み
      sheet.setName(name + '_old_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd'));
      console.log(`既存の ${name} シートを ${sheet.getName()} に名前変更しました`);
    }
    sheet = ss.insertSheet(name);
    const cols = HEADERS[name].length;
    sheet.getRange(1, 1, sheet.getMaxRows(), cols).setNumberFormat('@');
    sheet.getRange(1, 1, 1, cols).setValues([HEADERS[name]]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  });
}

function setupTriggers() {
  const handlers = ['createWeeklyPoll', 'postWeeklySummary'];
  ScriptApp.getProjectTriggers()
    .filter(t => handlers.indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('createWeeklyPoll').timeBased()
    .onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(20).inTimezone(TZ).create();
  ScriptApp.newTrigger('postWeeklySummary').timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(20).inTimezone(TZ).create();
}

// ===== LINE API =====
function push_(messages) {
  const to = prop_('GROUP_ID');
  if (!to) throw new Error('GROUP_ID が未設定です。Botをグループに招待してから何か操作してください。');
  const res = lineFetch_('post', '/message/push', { to: to, messages: messages });
  if (res === null) throw new Error('push に失敗しました。ログを確認してください。');
}

function reply_(replyToken, messages) {
  if (!replyToken) return;
  lineFetch_('post', '/message/reply', { replyToken: replyToken, messages: messages });
}

/** 成功時はJSON（空なら{}）、失敗時は null を返す */
function lineFetch_(method, path, payload) {
  const options = {
    method: method,
    headers: { Authorization: 'Bearer ' + prop_('CHANNEL_ACCESS_TOKEN') },
    muteHttpExceptions: true,
  };
  if (payload) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  const res = UrlFetchApp.fetch(LINE_API + path, options);
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code < 200 || code >= 300) {
    console.error(`LINE API ${method.toUpperCase()} ${path} -> ${code} ${text}`);
    return null;
  }
  return text ? JSON.parse(text) : {};
}

// ===== シート操作 =====
function spreadsheet_() {
  const id = prop_('SPREADSHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const sheet = spreadsheet_().getSheetByName(name);
  if (!sheet) throw new Error(`シート ${name} がありません。setupSheets を実行してください。`);
  return sheet;
}

/** 2行目以降を {列名: 値, _row: 行番号} の配列で返す。値はすべて文字列にそろえる */
function readRows_(sheet, headers) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  return values.map((vals, i) => {
    const row = { _row: i + 2 };
    headers.forEach((h, j) => { row[h] = cellStr_(vals[j], h); });
    return row;
  }).filter(r => r[headers[0]] !== '');
}

function cellStr_(v, header) {
  if (v instanceof Date) {
    const dateOnly = header === 'date' || header === 'start_date' || header === 'end_date';
    return Utilities.formatDate(v, TZ, dateOnly ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm:ss');
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

function appendRow_(sheet, headers, obj) {
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, headers.length)
    .setNumberFormat('@')
    .setValues([headers.map(h => (obj[h] === undefined ? '' : obj[h]))]);
}

function writeCells_(sheet, row, headers, patch) {
  Object.keys(patch).forEach(k => {
    const col = headers.indexOf(k) + 1;
    if (col > 0) sheet.getRange(row, col).setNumberFormat('@').setValue(patch[k]);
  });
}

function findPoll_(pollId) {
  return readRows_(sheet_(SHEET.POLLS), HEADERS.polls).find(r => r.poll_id === pollId) || null;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ===== 日付・文字列 =====
function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function nowStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function todayStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

/** 'yyyy-MM-dd' に n 日足す（タイムゾーンの影響を受けないよう UTC で計算） */
function addDays_(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function weekday_(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function daysUntilNextMonday_(dateStr) {
  return ((8 - weekday_(dateStr)) % 7) || 7;
}

function shortDate_(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${m}/${d}（${WEEKDAYS[weekday_(dateStr)]}）`;
}

function longDate_(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${m}月${d}日（${WEEKDAYS[weekday_(dateStr)]}）`;
}

function parseQuery_(s) {
  const out = {};
  String(s || '').split('&').forEach(kv => {
    if (!kv) return;
    const i = kv.indexOf('=');
    const k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
    out[k] = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1));
  });
  return out;
}
