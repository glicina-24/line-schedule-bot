// LINE日程調整Bot 回答画面（LIFF）
// 流れ: liff.init → IDトークンを付けて GAS の doPost を呼ぶ（get / submit）→ 送信できたら1秒後に閉じる
(() => {
  const { LIFF_ID, API_URL } = window.APP_CONFIG;
  const ORDER = ['OK', 'MAYBE', 'NG'];
  const LABELS = { OK: '参加', MAYBE: '未定', NG: '不参加', NONE: '未回答' };
  // ⭕️/△/❌ は絵文字と記号が混ざって見た目がそろわないので、同じ線の太さのアイコンで描く
  const ICONS = {
    OK: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/></svg>',
    MAYBE: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.8 21 19.5H3z"/></svg>',
    NG: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/></svg>',
    NONE: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg>',
  };
  const ERRORS = {
    auth: 'LINEの確認に失敗しました。画面を閉じて、もう一度開いてください。',
    not_member: 'このグループのメンバーだけが回答できます。',
    no_poll: '投票が見つかりません。',
    closed: 'この投票は終了しています。',
    bad_request: '送信内容が正しくありません。',
    server: 'サーバーでエラーが起きました。少し待ってからもう一度お試しください。',
    network: '通信できませんでした。電波の良いところで、もう一度お試しください。',
    bad_response: 'サーバーの応答を読み取れませんでした。管理者に連絡してください。',
    timeout: '応答がありません。電波の良いところで、もう一度お試しください。',
    init: 'LINEの準備に失敗しました。LINEアプリから開き直してください。',
  };
  const TIMEOUT_MS = 30000;
  const CLOSE_DELAY_MS = 1000;

  let pollId = '';
  let myName = '';
  let state = null;
  let message = null;   // { text, error }
  let draft = {};       // まだ送っていない選択 { 日付: 'OK' | 'MAYBE' | 'NG' }
  let sending = false;
  let completed = null; // 送信できた日数（完了画面を出している間）
  let fatal = false;    // 画面を出せないエラー（認証失敗など）

  const $ = id => document.getElementById(id);

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ===== GAS との通信 =====
  // Content-Type を text/plain にすると「単純リクエスト」になり、GAS が返せないプリフライトを避けられる
  async function api(action, extra) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action, idToken: liff.getIDToken(), p: pollId }, extra)),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { /* JSON 以外が返った */ }
      if (!data || typeof data !== 'object') {
        // 古いバージョンの GAS は "OK" だけを返す。エラーページ（HTML）のこともある
        console.error(action, 'JSON ではない応答', res.status, text.slice(0, 200));
        return { ok: false, error: 'bad_response' };
      }
      return data;
    } catch (e) {
      console.error(action, e);
      return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  function applyResponse(res) {
    if (res.me) myName = res.me.name;
    if (res.state) state = res.state;
    if (!res.ok) {
      message = { text: ERRORS[res.error] || ERRORS.server, error: true };
      if (['auth', 'not_member', 'no_poll', 'bad_response'].includes(res.error)) fatal = true;
    }
  }

  async function fetchState() {
    applyResponse(await api('get'));
    render();
    if (message && message.error) revealError();
  }

  async function submit() {
    const count = Object.keys(draft).length;
    if (!count || sending) return;
    sending = true;
    message = null;
    render();
    const res = await api('submit', { answers: draft });
    sending = false;
    if (res.ok) {
      draft = {};
      applyResponse(res);
      completed = res.saved;
      render();
      if (liff.isInClient()) setTimeout(() => liff.closeWindow(), CLOSE_DELAY_MS);
      return;
    }
    if (res.error === 'closed') draft = {};
    applyResponse(res); // それ以外のエラーは選択を残すので、もう一度押せる
    render();
    revealError();
  }

  // ボタンを押したときは選ぶだけ（送るのは「回答を送る」）
  function pick(date, answer) {
    if (!state || !state.poll.open || sending) return;
    const day = state.days.find(d => d.date === date);
    if (!day) return;
    if (day.mine === answer) delete draft[date]; // 送信済みと同じに戻したら変更なし
    else draft[date] = answer;
    message = null;
    render();
  }

  // ===== 表示 =====
  // エラーを見える位置に出す。上のお知らせへスクロールし、送信ボタンの上にも同じ文を出す
  function revealError() {
    const el = document.querySelector('.notice.error');
    if (!el) return;
    try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { el.scrollIntoView(); }
  }

  function renderSubmit() {
    const show = !!(!fatal && !completed && state && state.poll.open);
    $('submitBar').hidden = !show;
    if (!show) return;
    const barError = $('barError');
    barError.hidden = !(message && message.error);
    barError.textContent = message && message.error ? message.text : '';
    const count = Object.keys(draft).length;
    const btn = $('submitBtn');
    btn.disabled = sending || !count;
    btn.textContent = sending ? '送信中…' : count ? `回答を送る（${count}日分）` : '回答を送る';
  }

  // 日付ごとの内訳: 人数のチップ（押すと開く）＋ 回答ごとに名前をまとめた一覧
  function renderBreakdown(d) {
    const kinds = ORDER.concat('NONE');
    const chips = kinds.map(k => {
      const n = d.count[k];
      const mark = k === 'NONE' ? '未回答 ' : ICONS[k]; // 「− 1」はマイナスに見えるので文字にする
      return `<span class="chip ${k} ${n ? '' : 'zero'}">${mark}${n}</span>`;
    }).join('');
    const groups = kinds.map(k => {
      const people = d.people.filter(p => (p.answer || 'NONE') === k);
      if (!people.length) return '';
      const names = people.map(p => `<span class="${p.me ? 'me' : ''}">${esc(p.name)}</span>`).join('、');
      return `<div class="group"><span class="head ${k}">${ICONS[k]}${LABELS[k]}</span><span class="people">${names}</span></div>`;
    }).join('');
    return `<details class="breakdown"><summary>${chips}</summary><div class="groups">${groups}</div></details>`;
  }

  function render() {
    renderSubmit();
    $('pollLabel').textContent = state ? state.poll.label : '';
    let html = '';
    if (message) html += `<div class="notice ${message.error ? 'error' : ''}">${esc(message.text)}</div>`;
    if (fatal || !state) { $('app').innerHTML = html; return; }

    if (completed) {
      const how = liff.isInClient() ? 'この画面は自動で閉じます。' : 'この画面は閉じて大丈夫です。';
      html += `<div class="complete"><div class="check">✓</div><h2>回答を送りました</h2>
        <p>${completed}日分を保存しました。<br>${how}</p>
        <button class="link" data-review>回答を見直す</button></div>`;
      $('app').innerHTML = html;
      return;
    }

    html += `<div class="bar"><span>${esc(myName)} さん</span></div>`;
    if (!state.poll.open) html += '<div class="notice">この投票は終了しています</div>';
    if (state.poll.open && Object.keys(draft).length) {
      html += '<div class="notice">まだ送っていない変更があります。下の「回答を送る」を押してください。</div>';
    }

    state.days.forEach(d => {
      const selected = draft[d.date] || d.mine;
      const badge = draft[d.date] ? '<span class="badge">未送信</span>' : '';
      html += `<div class="card"><div class="day"><span class="label">${esc(d.label)}${badge}</span><div class="choices">`;
      ORDER.forEach(a => {
        html += `<button class="choice ${a} ${selected === a ? 'on' : ''}" data-date="${d.date}" data-answer="${a}" aria-label="${LABELS[a]}" ${state.poll.open && !sending ? '' : 'disabled'}>${ICONS[a]}</button>`;
      });
      html += '</div></div>' + renderBreakdown(d) + '</div>';
    });
    $('app').innerHTML = html;
  }

  document.addEventListener('click', e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'submitBtn') submit();
    else if (t.dataset.answer) pick(t.dataset.date, t.dataset.answer);
    else if ('review' in t.dataset) { completed = null; message = null; render(); }
  });

  // ===== 起動 =====
  async function start() {
    try {
      await liff.init({ liffId: LIFF_ID });
    } catch (e) {
      console.error('liff.init', e);
      fatal = true;
      message = { text: ERRORS.init, error: true };
      render();
      return;
    }
    if (!liff.isLoggedIn()) {
      liff.login({ redirectUri: location.href }); // LINEアプリの外で開いたとき
      return;
    }
    // liff.line.me/<ID>?p=… の p は、init のあとで URL に戻ってくる
    pollId = new URLSearchParams(location.search).get('p') || '';
    fetchState();
  }

  start();
})();
