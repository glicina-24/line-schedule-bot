# LINE日程調整Bot

GAS + スプレッドシート + LINE Messaging API で、グループの翌週の予定を投票・集計するBot。

- 毎週金曜20時: 翌週（月〜日）の投票を作成し、前回を終了
- 毎週日曜20時: 受付中の投票を集計してグループに投稿
- 回答は GitHub Pages に置いた LIFF の画面（`https://liff.line.me/<LIFF ID>?p=投票ID`）で行う

```
LINEの投票ボタン → GitHub Pages の回答画面（docs/, LIFF） → fetch（IDトークン付き） → GAS の doPost → スプレッドシート
```

## ファイル

| パス | 内容 |
| --- | --- |
| `src/main.js` | GAS。Webhook と回答画面のAPI（doPost）、トリガー、シート操作 |
| `docs/index.html` / `app.js` / `style.css` | 回答画面（GitHub Pages で公開、LIFFで開く） |
| `docs/config.js` | 回答画面の設定（LIFF ID と GAS の /exec のURL。公開してよい値だけ） |
| `src/appsscript.json` | GASのマニフェスト（タイムゾーン、ウェブアプリ設定） |

## 仕様とテスト

- 仕様は [spec.md](spec.md)。仕様を変えるときはテストも一緒に直す。
- 単体テストは本物の LINE・GAS を使わずに動く。

```sh
npm install   # 初回だけ（jsdom を入れる）
npm test
```

## 初回セットアップ（clasp）

```sh
npm install -g @google/clasp
clasp login                      # ブラウザでGoogleにログイン
```

1. https://script.google.com/home/usersettings で「Google Apps Script API」をオンにする
2. Apps Script の「プロジェクトの設定」から **スクリプトID** をコピーする
3. `.clasp.json.example` を `.clasp.json` にコピーし、スクリプトIDを入れる

```sh
cp .clasp.json.example .clasp.json
```

> `clasp pull` は GAS 側のコードで `src/` を上書きするので、初回は使わない。

## 反映の流れ

```sh
git add . && git commit -m "変更内容"
clasp push                       # src/ の内容でGASを上書き
git push
```

- 回答画面（`docs/`）の変更は `git push` だけで GitHub Pages に反映される。
- GAS（`src/`）の変更は `clasp push` のあと、Apps Script の「デプロイ → デプロイを管理 → 鉛筆 → 新しいバージョン」で更新する（URLは変わらない）。

## スクリプトプロパティ（GAS側で設定、gitには入れない）

| キー | 内容 |
| --- | --- |
| `CHANNEL_ACCESS_TOKEN` | LINEのチャネルアクセストークン（必須） |
| `GROUP_ID` | 投稿先グループ（未設定なら最初に届いたグループを自動保存） |
| `LIFF_ID` | 回答画面の LIFF ID |
| `LOGIN_CHANNEL_ID` | LIFF を作った LINE ログインチャネルのチャネルID |
| `SPREADSHEET_ID` | スプレッドシートに紐づかないスクリプトの場合のみ |

## 初回だけ手動で実行する関数

`setupSheets` → `setupTriggers` → `postJoinButton`
