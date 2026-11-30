# LINE日程調整Bot

GAS + スプレッドシート + LINE Messaging API で、グループの翌週の予定を投票・集計するBot。

- 毎週金曜20時: 翌週（月〜日）の投票を作成し、前回を終了
- 毎週日曜20時: 受付中の投票を集計してグループに投稿
- 回答はGASのWebページ（`WEBAPP_URL?p=投票ID`）で行う

## ファイル

| パス | 内容 |
| --- | --- |
| `src/main.js` | サーバー側の処理（doGet / doPost / トリガー / シート操作） |
| `src/answer.html` | 回答画面（HTMLとJS） |
| `src/style.html` | 回答画面のCSS（`include_('style')` で answer.html に差し込む） |
| `src/appsscript.json` | GASのマニフェスト（タイムゾーン、ウェブアプリ設定） |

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

`clasp push` のあと、Apps Script の「デプロイ → デプロイを管理 → 鉛筆 → 新しいバージョン」でウェブアプリを更新する（URLは変わらない）。

## スクリプトプロパティ（GAS側で設定、gitには入れない）

| キー | 内容 |
| --- | --- |
| `CHANNEL_ACCESS_TOKEN` | LINEのチャネルアクセストークン（必須） |
| `GROUP_ID` | 投稿先グループ（未設定なら最初に届いたグループを自動保存） |
| `WEBAPP_URL` | ウェブアプリの `/exec` のURL |
| `SPREADSHEET_ID` | スプレッドシートに紐づかないスクリプトの場合のみ |

## 初回だけ手動で実行する関数

`setupSheets` → `setupTriggers` → `postJoinButton`
