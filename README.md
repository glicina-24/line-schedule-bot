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

- メンバー向けの使い方は [MANUAL.md](MANUAL.md)。管理者の運用は、このREADMEの「管理者向け」以降。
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

## 管理者向け

### ふだんの運用

金曜と日曜の投稿は自動。ふだんは何もしなくてよい。

#### 手動で実行する関数

Apps Script のエディタで、上の関数一覧から選んで「実行」。

| こんなとき | 実行する関数 |
| --- | --- |
| 金曜の投票が届かなかった | `repostCurrentPoll` |
| 日曜の集計が届かなかった・出し直したい | `repostSummary`（同じ日に集計済みでも送る） |
| 集計の見た目を確かめたい（送信はしない） | `testSummaryLog` を実行し、ログの JSON を [Flex Message Simulator](https://developers.line.biz/flex-simulator/) に貼る |
| 参加ボタンの案内をもう一度出したい | `postJoinButton` |

`repostCurrentPoll`・`repostSummary`・`postJoinButton` は LINE の送信数（グループの人数分）を使う。無料プランは月200通まで（[spec.md の11章](spec.md#11-回数制限と上限)）。

#### メンバーの出入り

- 新しく入った人: グループに参加した時点、または回答画面を開いた時点で自動で登録される。
- 抜けた人: 自動で集計から外れる（members シートの active が `FALSE` になる）。
- 名前を変えた人: 次にグループに参加し直すか、参加ボタンを押したときに反映される。

#### 定期的に見ておくもの

- Apps Script の左の「実行数」: 失敗（赤）が続いていないか。
- LINE Official Account Manager の「利用と請求」: 月の送信数が200通に近づいていないか。
- [spec.md の「既知のリスク」](spec.md#既知のリスクと対策案未対応) にある「対策を入れるきっかけ」が起きていないか。


### コードを変えたとき

```sh
cd ~/projects/line-schedule-bot
npm test                         # 48件すべて通ることを確かめる
git add . && git commit -m "変更内容"
git push                         # 回答画面（docs/）が GitHub Pages に反映される
clasp push                       # GAS（src/）を更新する
```

| 変えた場所 | 反映のしかた |
| --- | --- |
| 回答画面（`docs/`） | `git push` だけ。反映まで最大10分ほどかかる（キャッシュ） |
| GAS（`src/`） | `clasp push` のあと、Apps Script の「デプロイ → デプロイを管理 → 鉛筆 → バージョン：**新しいバージョン** → デプロイ」。これを忘れると古いコードのまま動く |

- 仕様を変えたら `spec.md` とテスト（`test/`）も一緒に直す。
- `clasp push` で「Manifest file has been updated. Do you want to push and overwrite?」と聞かれたら `y`。


### 初めて導入するとき

1. **スプレッドシートとGAS**: スプレッドシートを作り、「拡張機能 → Apps Script」でプロジェクトを作る。
2. **clasp**: README の「初回セットアップ（clasp）」のとおりに `.clasp.json` を作り、`clasp push`。
3. **スクリプトプロパティ**（Apps Script の「プロジェクトの設定」）: `CHANNEL_ACCESS_TOKEN`、`LIFF_ID`、`LOGIN_CHANNEL_ID` を入れる（[spec.md の9章](spec.md#9-設定)）。
4. **ウェブアプリとしてデプロイ**: 「デプロイ → 新しいデプロイ → ウェブアプリ」。実行するユーザー「自分」、アクセス「全員」。`/exec` のURLを控える。
5. **LINE（Messaging API）**: Webhook URL に `/exec` のURLを入れ、Webhook をオンにする。
6. **LINEログインチャネルと LIFF**: Messaging API と **同じプロバイダー** にLINEログインチャネルを作り、「公開済み」にする。LIFF を追加（サイズ Full、エンドポイントURL は GitHub Pages のURL、Scope は `openid` と `profile`）。
7. **回答画面**: `docs/config.js` に LIFF ID と `/exec` のURLを入れて `git push`。GitHub の「Settings → Pages」で `main` の `/docs` を公開する。
8. **初回だけ実行**: Bot をグループに招待してから、`setupSheets` → `setupTriggers` → `postJoinButton` の順に実行する。


### 困ったとき

この Bot を作るときに実際に起きたことと、その原因。

| 症状 | 原因 | 直し方 |
| --- | --- | --- |
| 回答画面で「通信できませんでした」 | `docs/config.js` の `API_URL` が雛形のまま・間違っている | `/exec` のURLを入れて `git push` |
| 直したのに変わらない（回答画面） | GitHub Pages のキャッシュ（最大10分） | 10分ほど待つ。LINE を完全に終了して開き直す |
| 直したのに変わらない（GAS） | デプロイを新しいバージョンにしていない | 「デプロイを管理 → 新しいバージョン → デプロイ」 |
| 回答画面で「サーバーの応答を読み取れませんでした」 | GAS が古いバージョンか、エラーになっている | 上と同じ。直らなければ「実行数」でエラーを見る |
| 自分だけ開ける。ほかの人は Google のログインを求められる | ボタンのURLが `/dev`（テスト用。オーナーしか開けない） | 本番は必ず `/exec` を使う |
| パソコンで `/exec` を開くと「ファイルを開くことができません」 | Chrome で複数の Google アカウントにログインしている | シークレットウィンドウで開く（LINE からの利用には影響しない） |
| `clasp push` で「User has not enabled the Apps Script API」 | Apps Script API がオフ | https://script.google.com/home/usersettings でオンにし、数分待つ |
| `clasp push` したのにファイルが変わらない | 別のプロジェクトに push している | `.clasp.json` のスクリプトIDと「プロジェクトの設定」のIDを見比べる |
| 金曜の投票が届かない | トリガーがない、または push の失敗 | 左の時計アイコンでトリガーが2つあるか確認。「実行数」でエラーを見て、`repostCurrentPoll` |
| 日曜の集計が届かない | トリガーがない、または push の失敗（Flex の形が正しくないと LINE が 400 を返す） | 上と同じ確認のあと「実行数」のログを見て、`repostSummary` |
| 新しい人が回答できない（メンバーだけが…と出る） | Bot のいるグループに入っていない、または別のLINEアカウント | グループに招待する。LINEログインチャネルが Messaging API と同じプロバイダーか確かめる |
