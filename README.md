# LINE日程調整Bot

GAS + スプレッドシート + LINE Messaging API で、グループの翌週の予定を投票・集計するBot。

- 毎週木曜20時: 翌週（月〜日）の投票を作成し、前回を終了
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

木曜と日曜の投稿は自動。ふだんは何もしなくてよい。

#### 手動で実行する関数

Apps Script のエディタで、上の関数一覧から選んで「実行」。

| こんなとき | 実行する関数 |
| --- | --- |
| 木曜の投票が届かなかった | `repostCurrentPoll` |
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
npm test                         # 49件すべて通ることを確かめる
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
8. **初回だけ実行**: `setupSheets` → `setupTriggers` を実行する。グループへの招待と `postJoinButton` は、次の「使い始める」の手順で行う。


### 使い始める（グループで本番の運用を始めるとき）

「初めて導入するとき」の1〜8が済んでいる前提。上から順に進める。

#### 1. 本番を最新にする

```sh
cd ~/projects/line-schedule-bot
git status          # 「nothing to commit」で、「Your branch is up to date」なら OK
npm test            # 49件すべて通る
git push            # 回答画面（docs/）
clasp push          # GAS（src/）
```

- Apps Script の「デプロイ → デプロイを管理 → 鉛筆 → バージョン：**新しいバージョン** → デプロイ」。
- 関数 `testSummaryLog` を実行し、エラー（赤）が出ないことを確かめる。受付中の投票がなければ「受付中の投票がありません」と出るだけで正常。

#### 2. 投稿先のグループを確かめる

Bot が投稿するのは、スクリプトプロパティの `GROUP_ID` のグループだけ。最初にイベントが届いたグループが自動で入り、ほかのグループは無視される。

- **本番のグループでしか試していない**: そのままでよい。
- **テスト用のグループで試していた**: 切り替える。
  1. テスト用のグループから Bot を外す（またはテスト用のグループを削除する）。
  2. 「プロジェクトの設定 → スクリプトプロパティ」で `GROUP_ID` を削除する。
  3. 本番のグループに Bot を招待する（招待した時点で、そのグループが `GROUP_ID` に入る）。
  4. スクリプトプロパティを開き直し、`GROUP_ID` が入ったことを確かめる。

#### 3. テストのデータを消す

スプレッドシートの各シートで、**見出し（1行目）は残し**、テストの行だけを消す。

| シート | 消すもの |
| --- | --- |
| `polls` | テストで作った投票。迷ったら全部消してよい |
| `votes` | テストの回答。`polls` を全部消したなら全部消す |
| `members` | 本番のグループにいない人の行。本番のメンバーの行は残してよい |

#### 4. トリガーを確かめる

Apps Script の左の時計アイコンに、次の2つがあること。なければ `setupTriggers` を実行する。

| 関数 | いつ |
| --- | --- |
| `createWeeklyPoll` | 毎週木曜 20〜21時 |
| `postWeeklySummary` | 毎週日曜 20〜21時 |

#### 5. メンバーに知らせて、参加登録してもらう

1. 下の案内文をグループに投稿する（自分で送る。Bot の送信数は使わない）。
2. 関数 `postJoinButton` を実行する。グループに「参加する」ボタンが届く。
3. 全員が押したら、`members` シートに全員が並んでいることを確かめる。押していない人も、「回答する」を開いた時点で登録される。

> **案内文（そのまま貼れる）**
>
> 日程調整Botを入れました！
> ・毎週木曜の夜に、翌週（月〜日）の投票が届きます。「回答する」から日ごとに ○ / △ / × を選んで、最後に「回答を送る」を押してください。
> ・日曜の夜に、集まれそうな日（有力候補日）の途中集計が届きます。
> ・回答は次の木曜の夜まで何度でも変えられます。
> 最初に、このあと届く「参加する」を一度だけ押してください。
> 使い方: https://github.com/glicina-24/line-schedule-bot/blob/main/MANUAL.md

#### 6. 最初の投票を出す

- **次の木曜を待つ**: 何もしなくてよい。木曜20時に自動で届く。
- **すぐ始める**: 関数 `createWeeklyPoll` を実行する。**次の月曜から**の1週間の投票が届く（例: 12/5（土）に実行すると 12/7（月）〜12/13（日））。
  - ログに「作成済みのためスキップ」と出たら、その週の投票はもうある。`repostCurrentPoll` で投稿し直す。
  - 週の途中に出しても、その週の木曜のトリガーは同じ投票を二重に作らない。

投票が届いたら、まず自分で「回答する」を開き、回答を送れることを確かめる。

#### 7. 最初の1週間に見ること

| いつ | 見ること | 届かないとき |
| --- | --- | --- |
| 投票を出した直後 | ほかのメンバーも「回答する」から回答を送れるか | 「困ったとき」の表 |
| 日曜 20〜21時 | 途中集計が届いたか。回答済みの人数が合っているか | 「実行数」でエラーを見て `repostSummary` |
| 次の木曜 20〜21時 | 締め切りのお知らせと次の週の投票が届いたか | 「実行数」でエラーを見て `repostCurrentPoll` |

ここまで問題なければ、あとは「ふだんの運用」のとおり。ふだんは何もしなくてよい。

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
| 木曜の投票が届かない | トリガーがない、または push の失敗 | 左の時計アイコンでトリガーが2つあるか確認。「実行数」でエラーを見て、`repostCurrentPoll` |
| 日曜の集計が届かない | トリガーがない、または push の失敗（Flex の形が正しくないと LINE が 400 を返す） | 上と同じ確認のあと「実行数」のログを見て、`repostSummary` |
| 新しい人が回答できない（メンバーだけが…と出る） | Bot のいるグループに入っていない、または別のLINEアカウント | グループに招待する。LINEログインチャネルが Messaging API と同じプロバイダーか確かめる |
