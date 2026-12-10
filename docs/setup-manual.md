# EmDash（Cloudflare）＋ Xserver 静的配信 構築マニュアル

このリポジトリと同じ構成を、別のサイト・別のアカウントでゼロから作るための手順書です。上から順に進めれば、管理画面で記事を書いて公開すると、Astro テンプレートと同じ見た目の静的サイトが Xserver に出る状態になります。

仕組みの詳細やコマンドの一覧は [README](../README.md) にあります。このマニュアルは「作る順番」と「つまずいた所」に絞っています。

## 目次

1. [全体像](#1-全体像)
2. [準備するもの](#2-準備するもの)
3. [リポジトリを用意する](#3-リポジトリを用意する)
4. [CMS を Cloudflare Workers に出す](#4-cms-を-cloudflare-workers-に出す)
5. [Cloudflare Access で CMS を閉じる](#5-cloudflare-access-で-cms-を閉じる)
6. [ビルド用のトークンを 3 種類作る](#6-ビルド用のトークンを-3-種類作る)
7. [Xserver の SSH を用意する](#7-xserver-の-ssh-を用意する)
8. [GitHub Secrets を登録する](#8-github-secrets-を登録する)
9. [初回の公開と確認](#9-初回の公開と確認)
10. [記事の公開で自動反映させる](#10-記事の公開で自動反映させる)
11. [本公開する（noindex を外す）](#11-本公開するnoindex-を外す)
12. [日々の運用](#12-日々の運用)
13. [つまずきやすい所](#13-つまずきやすい所)
14. [この構成でできないこと](#14-この構成でできないこと)
15. [メールフォームを付ける（任意）](#15-メールフォームを付ける任意)
16. [公開承認を使う](#16-公開承認を使う)

---

## 1. 全体像

```
                  ┌───────────── Cloudflare ─────────────┐
 編集者 ──ログイン──▶│ Access ─▶ Worker（EmDash 管理画面・API）│
                  │              │ D1（記事）  R2（画像）       │
                  └──────────────┼──────────────────────────┘
                                 │ ① 公開ボタン → GitHub を起動
                                 ▼
                  ┌──────── GitHub Actions ────────┐
                  │ npm run build:xserver          │
                  │  ・Astro で全ページを静的生成     │ ← D1/R2 を直接読む
                  │  ・URL 書き換え、画像の取り込み   │ ← 画像は Access 経由
                  │  ・検索の索引（Pagefind）        │
                  └──────────────┬─────────────────┘
                                 │ ② rsync（SSH）
                                 ▼
                  ┌──────── Xserver（Apache）────────┐
 読者 ─────────────▶│ 静的 HTML / CSS / 画像 / 索引     │
                  └─────────────────────────────────┘
```

- **CMS**（管理画面・データベース・画像）は Cloudflare に置き、Cloudflare Access で関係者以外から見えなくします。
- **公開サイト**は静的ファイルだけで、Xserver に置きます。サーバー側のプログラムはありません。
- **見た目**は Astro テンプレート（`src/`）が1つだけです。Worker と Xserver の両方が同じテンプレートを使います。

## 2. 準備するもの

| もの | 用途 | 備考 |
| --- | --- | --- |
| Cloudflare アカウント | CMS（Workers・D1・R2・Access） | Access は 50 ユーザーまで無料 |
| GitHub アカウント | リポジトリと Actions | |
| Xserver の契約 | 公開サイト | SSH が使えるプラン |
| Node.js 22 以降、Git | 手元の作業 | |
| （任意）GitHub CLI `gh` | Secrets の確認など | |

公開先の URL を決めておきます。このマニュアルでは例として次を使います。

- 公開 URL: `https://example.com/blog/`（ドメイン直下なら `https://example.com/`）
- Worker の名前: `my-blog`

---

## 3. リポジトリを用意する

**このリポジトリを複製して名前を変えるのが一番早く、確実です。** 公式テンプレートから作り直すと、Xserver 用の改修（[一覧](#参考-公式テンプレートに足している変更)）を全部やり直すことになります。

1. このリポジトリを複製し、新しいリポジトリとして push します。

   ```bash
   git clone https://github.com/midoro-web/emdash-test.git my-blog
   cd my-blog
   rm -rf .git && git init && git add -A && git commit -m "Initial commit"
   git remote add origin https://github.com/<あなた>/<my-blog>.git
   git push -u origin main
   ```

2. 名前を自分のものに置き換えます。

   | ファイル | 変える所 |
   | --- | --- |
   | `wrangler.jsonc` | `name`、`database_name`、`bucket_name`。`database_id` の行は**一旦削除**（手順 4 で入れ直す） |
   | `wrangler.static.jsonc` | `wrangler.jsonc` と同じ値（`name`、`database_name`、`database_id`、`bucket_name`） |
   | `package.json` | `name` |
   | `astro.static.config.mjs` | `SITE_BASE`・`SITE_URL` の既定値（`/emdash-test`、`https://test-cyujo.com/emdash-test`） |
   | `static-export/xserver.mjs` | `SITE_BASE`・`SITE_URL` の既定値（同上） |
   | `.github/workflows/publish-xserver.yml` | 変更不要（値はすべて Secrets から読む） |
   | `README.md`、このマニュアル | 例の URL やリポジトリ名 |

3. 依存関係を入れ、暗号化キーを作ります。

   ```bash
   npm install
   cp .env.example .env
   npx emdash secrets generate
   ```

   表示された値を `.env` の `EMDASH_ENCRYPTION_KEY` に入れます。**この値はなくさないでください**（プラグインの秘密値の暗号化に使います）。`.env` は Git に入りません。

4. 手元で CMS が動くか確認します。

   ```bash
   npm run dev
   ```

   <http://localhost:4321/_emdash/admin> を開き、初期設定（サイト名・管理者）を済ませます。ここで入れた内容は手元のデータベースだけに入ります。本番は手順 4 で別に設定します。

---

## 4. CMS を Cloudflare Workers に出す

1. Cloudflare にログインします。

   ```bash
   npx wrangler login
   ```

2. デプロイします。初回は D1 データベースと R2 バケットが `wrangler.jsonc` の名前で自動的に作られます。

   ```bash
   npm run deploy
   ```

3. 作られた D1 の ID を確認し、`wrangler.jsonc` と `wrangler.static.jsonc` の両方に `database_id` として書き込みます。以後のデプロイが同じデータベースに結び付きます。

   ```bash
   npx wrangler d1 list
   ```

4. 本番の暗号化キーを Worker に登録します。手元の `.env` と同じ値にします。

   ```bash
   npx wrangler secret put EMDASH_ENCRYPTION_KEY
   ```

5. データベースのマイグレーションを適用します。Worker が初回アクセスで **HTTP 503**（`Database migrations are required`）を返したら、この手順が必要です。

   - Cloudflare の **My Profile → API Tokens** で、アカウント権限 **D1: Edit** のトークンを作ります（手順 6-3 のトークンでも代用できます）。
   - PowerShell の例:

     ```powershell
     npm run build
     $env:CLOUDFLARE_ACCOUNT_ID = "<npx wrangler whoami の Account ID>"
     $env:CLOUDFLARE_API_TOKEN = "<D1 Edit のトークン>"
     npm run migrate:remote:status
     npm run migrate:remote
     npm run migrate:remote:check
     ```

   `migrate:remote` は対象のデータベースを表示して `[y/N]` と聞くので、確認して `y` を入力します。詳しくは README の「Cloudflare へ CMS を出す」を見てください。

6. `https://my-blog.<サブドメイン>.workers.dev/_emdash/admin` を開き、本番の初期設定（サイト名・管理者）を行います。記事もここで書きます。

> **注意**: Worker の URL を知っていれば誰でも初期設定画面を開けてしまうので、手順 4-6 が終わったらすぐに手順 5 で Access をかけてください。

---

## 5. Cloudflare Access で CMS を閉じる

### 5-1. Worker に Access をかける

1. Cloudflare ダッシュボードで **Workers & Pages → my-blog → 設定 → ドメインとルート** を開きます。
2. `workers.dev` の行で **Cloudflare Access を有効にする**を選びます。Zero Trust の **アクセス → アプリケーション** に「my-blog - Cloudflare Workers」というアプリが作られます。
3. そのアプリのポリシーで、管理画面に入る人のメールアドレスを **Allow（許可）** にします。

### 5-2. GitHub Actions 用のサービストークンを作る

GitHub Actions は画像をダウンロードするために Access を通る必要があります。人のログインの代わりに「サービストークン」を使います。

1. Zero Trust の **アクセス → サービス認証情報 → サービストークン → サービストークンを作成** を開きます。
2. 名前（例: `my-blog-github-actions`）を付けて作成します。
3. 表示される **Client ID**（末尾が `.access`）と **Client Secret** を控えます。**Secret はこの画面でしか表示されません。**

### 5-3. サービストークンを通すポリシーを足す（重要）

1. アプリ「my-blog - Cloudflare Workers」の **ポリシー → ポリシーを追加** を開きます。
2. 次のように設定します。

   | 項目 | 値 |
   | --- | --- |
   | ポリシー名 | `github-actions-service-token` |
   | アクション | **サービス認証**（Service Auth） |
   | 含める（Include） | セレクター **サービストークン** → `my-blog-github-actions` |
   | 必須・除外 | 空のまま |

3. ポリシーを保存し、**アプリ側にも割り当てて保存**します。アプリ一覧のポリシー欄に、メールの Allow とこのポリシーの 2 つが並んでいれば完了です。

> **よくある失敗**: サービストークンを **Allow** のポリシーに入れても通りません（403 になります）。アクションは必ず **サービス認証** にします。

---

## 6. ビルド用のトークンを 3 種類作る

| # | トークン | どこで作る | 用途 |
| --- | --- | --- | --- |
| 6-1 | サービストークン | 手順 5-2 で作成済み | 画像のダウンロード時に Access を通る |
| 6-2 | EmDash API トークン | EmDash 管理画面 | 画像のダウンロード（EmDash の認証） |
| 6-3 | Cloudflare API トークン | Cloudflare ダッシュボード | ビルド中に本番の D1・R2 を読む |

### 6-2. EmDash API トークン

1. 本番の管理画面で **Settings → API Tokens** を開きます。
2. トークン名（例: `static-export`）を付け、スコープは次の 2 つだけにチェックします。

   | 画面の表示 | スコープ |
   | --- | --- |
   | コンテンツの読み取り | `content:read` |
   | 設定の参照 | `settings:read` |

3. 表示された `ec_pat_...` を控えます。

> 作成後にスコープは変えられません。足りなければ作り直して、GitHub Secrets の値も入れ替えます。

### 6-3. Cloudflare API トークン

1. <https://dash.cloudflare.com/profile/api-tokens> → **トークンを作成** を開きます。
2. トークン名を入れ、ポリシーは一覧の一番上の **「最初から作成」（Custom）** を選びます（「Cloudflare Workers を編集する」などのテンプレートは権限が多すぎるので使いません）。
3. 権限を 3 つ追加します。

   | 対象 | 権限 | レベル |
   | --- | --- | --- |
   | アカウント | D1 | 編集 |
   | アカウント | Workers R2 ストレージ | 編集 |
   | アカウント | Workers スクリプト | 編集 |

   Workers スクリプトの権限が要るのは、ビルド中のリモート接続が一時的な Worker を使うためです。

4. 対象アカウントは自分のアカウントだけにし、IP 制限は付けません（GitHub Actions の IP は毎回変わるため）。
5. 作成されたトークンを控えます（この画面でしか表示されません）。
6. Account ID を確認します。

   ```bash
   npx wrangler whoami
   ```

---

## 7. Xserver の SSH を用意する

1. パスフレーズなしの鍵を作ります。

   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/xserver_myblog -C "github-actions-myblog" -N ""
   ```

2. Xserver のサーバーパネルで **SSH設定** を開き、SSH を **ON** にします。
3. **公開鍵登録・更新** に `~/.ssh/xserver_myblog.pub` の中身（`ssh-ed25519 AAAA...` の 1 行）を登録します。
4. **国外 IP からの SSH 接続を許可します。** GitHub Actions は海外（米国）から接続するので、サーバーパネルの国外 IP アクセス制限で SSH が拒否されていると、`Connection closed` で失敗します。
5. 手元から接続を確かめ、配置先の絶対パスを調べます。

   ```bash
   ssh -p 10022 -i ~/.ssh/xserver_myblog <サーバーID>@<サーバーID>.xsrv.jp
   cd ~/example.com/public_html && pwd
   ```

   サブディレクトリに置くなら、そのディレクトリ（例: `/home/<サーバーID>/example.com/public_html/blog`）を作っておきます。

> **注意**: デプロイは `rsync --delete` で、配置先の中にあってビルドに無いファイルを**消します**。他のサイトやファイルが入っているディレクトリを配置先にしないでください。

---

## 8. GitHub Secrets を登録する

GitHub のリポジトリで **Settings → Secrets and variables → Actions → New repository secret** から登録します。

| Name | 値の例 | どこから |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | （トークン） | 手順 6-3 |
| `CLOUDFLARE_ACCOUNT_ID` | `c7e8de...` | `npx wrangler whoami` |
| `EMDASH_URL` | `https://my-blog.<サブドメイン>.workers.dev` | Worker の URL（末尾の `/` なし） |
| `EMDASH_TOKEN` | `ec_pat_...` | 手順 6-2 |
| `EMDASH_HEADERS` | 下を参照 | 手順 5-2 |
| `SITE_URL` | `https://example.com/blog` | 公開 URL |
| `SITE_BASE` | `/blog`（ドメイン直下なら `/`） | 公開 URL のパス |
| `XSERVER_HOST` | `sv12345.xsrv.jp` | サーバーパネル |
| `XSERVER_USER` | `sv12345`（サーバー ID） | サーバーパネル |
| `XSERVER_SSH_KEY` | 秘密鍵の全文 | `~/.ssh/xserver_myblog`（`.pub` ではない方） |
| `XSERVER_DEPLOY_PATH` | `/home/sv12345/example.com/public_html/blog` | 手順 7-5 |

`EMDASH_HEADERS` は 2 行で入れます。

```
CF-Access-Client-Id: xxxxxxxxxxxxxxxx.access
CF-Access-Client-Secret: xxxxxxxxxxxxxxxxxxxxxxxx
```

`XSERVER_SSH_KEY` は `-----BEGIN OPENSSH PRIVATE KEY-----` の行から `-----END OPENSSH PRIVATE KEY-----` の行まで、**1 文字も削らずに**貼ります。BEGIN・END の行を消すと読めません。

任意の Secrets（`XSERVER_PORT`、`XSERVER_RSYNC_EXCLUDES`、`SITE_ALLOW_INDEXING`）は README の「GitHub Secrets」を見てください。`SITE_ALLOW_INDEXING` は本公開まで**登録しません**。

---

## 9. 初回の公開と確認

1. GitHub の **Actions → Publish static site to Xserver → Run workflow** で実行します（main への push でも動きます）。
2. 成功すると、ログの「Build static HTML with Astro」に次のような行が出ます。

   ```
   Indexed 21 page(s) for search.
   Downloaded 7 media file(s).
   Kept 9 asset(s); removed 108 unused (19.4 MB).
   Rewrote 22 page(s) under /blog in .../dist-xserver/client/blog.
   ```

3. 公開 URL を開いて確認します。

   | 確認すること | 見方 |
   | --- | --- |
   | トップ・記事・固定ページ・カテゴリ・タグが開く | ブラウザ |
   | 画像が出る | ブラウザ |
   | 検索（`/blog/search/?q=語句`）で結果が出る | ブラウザ |
   | 存在しない URL で 404 ページ | ブラウザ |
   | noindex が付いている | 下の「noindex の確かめ方」 |

失敗したら [13. つまずきやすい所](#13-つまずきやすい所) を見てください。

### Actions の実行の見方

1 回の実行は 1〜2 分です。成否は、ログの中身ではなく**実行一覧のアイコン**で判断します。

| アイコン | 状態 |
| --- | --- |
| 黄色の丸（回転） | 実行中 |
| 緑のチェック | 成功 |
| 赤のバツ | 失敗。ログの赤い行から原因を見る（[13 章](#13-つまずきやすい所)） |

ログを見ていて「止まっている」ように見えても、たいてい正常です。

- 最後の手順「Publish to Xserver」は、rsync が**転送したファイルを表示しない設定**で動きます。成功しても、最後に出るのは次の警告だけです。

  ```
  ** WARNING: connection is not using a post-quantum key exchange algorithm.
  ** This session may be vulnerable to "store now, decrypt later" attacks.
  ** The server may need to be upgraded. See https://openssh.com/pq.html
  ```

  これは「Xserver の SSH が最新の暗号方式（耐量子暗号）に未対応」という注意書きで、毎回出ます。通信は暗号化されており、失敗でもありません。対応するのは Xserver 側なので、こちらでできることはありません。
- Xserver への接続が一時的に失敗すると、`ssh-keyscan attempt 1 did not reach ...; retrying in 15s` や `rsync attempt 1 failed; retrying in 30s` と出て、最大 3 回までやり直します。その後に緑になれば問題ありません。3 回とも失敗すると赤になります。
- 転送中（数秒〜十数秒）にログを開くと、この警告の後で止まっているように見えます。ページを再読み込みして、アイコンが緑になっていれば完了です。
- ワークフローには **20 分の上限**があります。黄色のまま 20 分を過ぎると自動で失敗になります。それより前に黄色のまま長く動かない場合は、Xserver への SSH 接続で待たされている可能性があります（[13 章](#13-つまずきやすい所)の SSH の行）。

実行のきっかけ（`push`、`workflow_dispatch`、`schedule`）は、実行一覧の各行に表示されます。記事の公開で起動した実行は `workflow_dispatch`、1 日 2 回の定期実行は `schedule` です。

### noindex の確かめ方

本公開まで、全ページに次の 2 つが付きます。

- HTTP ヘッダー `X-Robots-Tag: noindex, nofollow`（RSS や画像にも付く）
- ページ内の `<meta name="robots" content="noindex, nofollow">`

meta タグは `<head>` の中にありますが、手前に 1 行の長いフォント指定（`<style>`）があるため、ソースを上から眺めても**見落としやすい**です。次のどれかで確かめます。

- `Ctrl+U` でソースを開き、`Ctrl+F` で `robots` を検索する
- `F12` → **Elements** で `<head>` を開く
- `F12` → **Network** → 再読み込み → 一番上のリクエストの **Response Headers** で `X-Robots-Tag` を見る
- コマンドなら `curl -sI https://example.com/blog/ | grep -i x-robots`

---

## 10. 記事の公開で自動反映させる

**この章を済ませないと、管理画面で記事を公開しても Xserver には出ません。** Worker のサイト（管理画面のプレビュー）にはすぐ出るので、「公開したのに Xserver だけ古い」状態になります。

この章の前の時点で Xserver が更新されるのは、次のときだけです。

| きっかけ | 当てにできるか |
| --- | --- |
| main への push | ○（コードを変えたときだけ） |
| Actions の **Run workflow**（手動） | ○（毎回人が押す必要がある） |
| 1 日 2 回の定期実行（日本時間 3:00 と 15:00） | **✕**。GitHub の定期実行は混雑時に遅れたり飛ばされたりします。実際、構築直後は一度も動きませんでした。取りこぼしの保険と考えてください |

管理画面で「公開」を押したら自動でビルドが走るよう、同梱のプラグイン **GitHub dispatch** に GitHub のトークンを設定します。

### 10-1. GitHub のトークンを作る

<https://github.com/settings/personal-access-tokens/new>（**Fine-grained token**）を開きます。

| 項目 | 設定 |
| --- | --- |
| Token name | `my-blog-dispatch` など |
| Expiration | 任意。**期限が切れると自動反映が黙って止まる**ので、長め（例: 1 年）にして期限の日を控えておく |
| Repository access | **Only select repositories** → このリポジトリだけ |
| Permissions → Repository permissions | **Actions: Read and write**（ほかは No access のまま） |

**Generate token** で表示される `github_pat_...` は一度しか表示されません。チャットなどに貼らず、そのまま 10-2 で入力します。

### 10-2. 管理画面に設定する

管理画面（`https://<Worker>.workers.dev/_emdash/admin`）→ プラグイン → **GitHub dispatch** の設定を開き、次のように入れて保存します。

| 項目 | 入力 |
| --- | --- |
| 公開時に GitHub Actions を起動する | ON |
| GitHub リポジトリ | `<あなた>/<my-blog>`。**`owner/name` だけ**を入れる（`https://github.com/...` の URL ではない） |
| GitHub トークン | 10-1 の `github_pat_...` |
| 起動方法 | `workflow_dispatch（推奨）` |
| Workflow ファイル名 | `publish-xserver.yml`（初期値のまま） |
| 起動するブランチ | `main`（初期値のまま） |
| 対象コレクション | **`posts,pages`**（初期値は `posts` だけで、About などの固定ページを直しても反映されない） |

トークンは管理画面の設定に、Worker の `EMDASH_ENCRYPTION_KEY` で暗号化して保存されます。管理画面の欄を空にして、Worker の秘密値（`npx wrangler secret put GITHUB_DISPATCH_TOKEN`、`GITHUB_DISPATCH_REPOSITORY`）で渡すこともできます。

### 10-3. 確かめる

1. 手元のターミナルで Worker のログを流しておきます（リポジトリのフォルダで実行）。

   ```bash
   npx wrangler tail <Worker 名> --format pretty
   ```

2. テスト記事を公開します（公開済みの記事を少し直して **公開** し直すのでも構いません。下書きの保存だけでは起動しません）。
3. ログに次の行が出れば、GitHub が受け付けています。

   ```
   [plugin:github-dispatch] GitHub dispatch accepted
   ```

4. GitHub の **Actions** に `workflow_dispatch` の実行が自動で出て、1〜2 分後に Xserver に反映されることを確認します。

ログの行で原因が分かります。

| ログ | 意味 | 対処 |
| --- | --- | --- |
| `GitHub dispatch accepted` | 成功 | — |
| `GitHub dispatch skipped: invalid repository` | リポジトリ欄が `owner/name` の形でない（URL を貼った、余計な文字がある） | `owner/name` だけにして保存し直す |
| `GitHub dispatch skipped: missing token` | トークンが入っていない | 10-2 でトークンを入れる |
| `GitHub dispatch skipped: collection not selected` | 公開したものが対象コレクションに無い（例: `pages` を足していない） | 対象コレクションを `posts,pages` にする |
| `GitHub dispatch skipped: disabled` | 「公開時に GitHub Actions を起動する」が OFF | ON にする |
| `GitHub dispatch failed`（status 401・403・404） | トークンの期限切れ・権限不足・対象リポジトリ違い、または Workflow ファイル名の誤り | 10-1 でトークンを作り直す、ファイル名を確認する |
| 何も出ない | 公開ではなく下書き保存だった、または Worker に古い版がデプロイされている | 公開し直す。`npm run deploy` |

実際の構築では、リポジトリ欄に URL を貼って `invalid repository` で止まっていました。新しい版のプラグインは URL や末尾の `.git` を自動で `owner/name` に直しますが、反映には Worker の再デプロイ（`npm run deploy`）が必要です。

### 予約投稿と、承認してからの公開

- **予約投稿**: 予約した時刻に、Worker の定期処理（毎分の Cron Trigger）が公開します。このときも通常の公開と同じフックが動くので、GitHub のビルドは自動で起動します。公開の時刻から 1 分ほど遅れることがあります。
- **承認してからの公開**: Admin 以外が記事を公開・予約するには、作成者以外の Admin の承認が必要です（公開承認プラグイン、[16 章](#16-公開承認を使う)）。承認されたあとの公開も通常の公開なので、ビルドは自動で起動します。確認には、下書きと公開中の版の比較や、記事ごとの編集コメント（Editorial comments）も使えます。

### ビルドの失敗と同期漏れ

公開のたびに全ページを作り直すので、**一度ビルドが成功すれば、その時点の公開内容と必ず一致**します。ずれが残るのは、通知が届かなかったときや、ビルドが失敗したときです。

- **自動の確認**: `Check Xserver is in sync` のワークフローが 30 分ごとに（Cloudflare の Cron で動く `workers/sync-trigger` の Worker が起動する。GitHub 自身の定期実行は混雑で数時間〜半日遅れることがあるので予備）、サイトの `build-info.json`（ビルドしたときの公開記事と版の一覧）と EmDash の今の公開状態を照合します。ずれていれば公開ワークフローを自動で起動し直します。main の直近 2 回のビルドが続けて失敗しているときは起動し直さず、確認のジョブを失敗させて通知します（main 以外のブランチでの実行は数えません）。
- **手動で確認する**: Actions の **Check Xserver is in sync → Run workflow** を押すと、すぐに照合します。ログに `The site is up to date.`、またはずれている記事の一覧が出ます。
- **失敗したビルドを再実行する**: Actions で失敗した実行（赤のバツ）を開き、**Re-run jobs**（または **Run workflow** で新しく実行）を押します。原因が一時的なもの（ネットワークなど）なら、これで直ります。main の実行が Xserver への送信（Publish to Xserver）で落ちたときは、`Re-run a failed Xserver publish` のワークフローが自動で 2 回までやり直すので、まずその結果を待ちます（実行の Attempt が 2、3 と増えます）。2 回続けて失敗するなら、ログの赤い行から原因を直してから実行します（[13 章](#13-つまずきやすい所)）。
- **失敗の通知**: GitHub は、失敗した実行をきっかけにしたユーザーにメールで知らせます。通知を受け取る人の GitHub の **Settings → Notifications → Actions** で、失敗時のメールを ON にしておきます。

### 自動では起動しない変更

起動のきっかけは「記事・固定ページの**公開**と**非公開**」だけです。次の変更では起動しません。反映したいときは、記事を何か 1 つ公開し直すか、Actions の **Run workflow** を押します。

- 下書きの保存
- サイト名・タグラインなどのサイト設定
- メニュー、ウィジェット
- カテゴリ・タグの名前の変更（記事を公開し直すまで反映されない）

---

## 11. 本公開する（noindex を外す）

本公開までは、検索エンジンに載らないよう二重に止めています。両方を外します。

1. **EmDash の管理画面**: サイト設定のステージング（検索エンジンから隠す設定）を解除します。初期設定で作ったサイトは、最初はステージングになっています。
2. **GitHub Secrets**: `SITE_ALLOW_INDEXING` を `1` で登録します。
3. Actions を実行し、`X-Robots-Tag` が消え、ページの `<meta name="robots">` が無くなったことを確認します（確かめ方は [9 章](#noindex-の確かめ方)）。

ドメイン直下の `robots.txt` も確認します。サブディレクトリに置いた場合（例: `/blog/`）、検索エンジンが読むのはドメイン直下の `https://example.com/robots.txt` だけです。ここが `Disallow: /` のままだと、noindex を外してもクロールされません。

---

## 12. 日々の運用

| やりたいこと | 手順 |
| --- | --- |
| 記事を書く・直す | 管理画面で編集して「公開」。手順 10 を済ませていれば自動で反映 |
| 見た目・ページ構成を変える | `src/` を直して push（Xserver に反映）。Worker 側にも反映するには `npm run deploy` も実行（下の「Worker と Xserver のずれ」） |
| プラグイン（`plugins/`）を直す | push だけでは動きが変わらない。プラグインは Worker の中で動くので `npm run deploy` が必要 |
| サイト名・メニュー・ウィジェットを変える | 管理画面で変更して保存。次の公開か手動実行で反映 |
| EmDash を更新する | 依存関係を上げて `npm run deploy`。503 が出たら手順 4-5 のマイグレーション |
| 反映されないとき | Actions の実行履歴とログを見る。公開した時刻に `workflow_dispatch` の実行が無ければ、10 章の設定（トークンの期限切れを含む） |
| GitHub のトークンの期限が近い | 10-1 で作り直し、10-2 の「GitHub トークン」を入れ替える |

### Worker と Xserver のずれ

GitHub Actions がデプロイするのは **Xserver だけ**です。Worker（管理画面とそのプレビュー、`<Worker>.workers.dev` の表示）は `npm run deploy` を実行したときにしか更新されません。そのため、テンプレートやプラグインを push しただけだと次のようにずれます。

| 変更 | Xserver | Worker |
| --- | --- | --- |
| 記事・固定ページの公開 | 自動で反映（10 章） | すぐ反映 |
| `src/`（テンプレート）を push | 反映 | **古いまま**（新しいページは 404、プレビューの見た目が違う） |
| `plugins/` を push | 影響なし | **古いまま**（公開時の動きが変わらない） |

テンプレートやプラグインを変えたら、push に加えて `npm run deploy` を実行してください。今どの時点のコードが Worker に入っているかは、次で確かめられます。

```bash
npx wrangler deployments list --name <Worker 名>
```

テンプレートに**新しいページを足す**ときは、次を守ります（守らないと Xserver で 404 になったり、壊れた部品が出たりします）。

- `[slug]` のような動的ページには、`src/utils/static-paths.ts` の関数を使って `getStaticPaths()` を足す。
- サーバーが必要な部品（コメント、API を呼ぶ処理、`?query` で中身が変わるページ）は、`import.meta.env.STATIC_EXPORT` が真のときに出さない。

---

## 13. つまずきやすい所

実際の構築で起きたものです。

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| 画像のダウンロードで **HTTP 403**、ログに `source: Cloudflare Access` | サービストークンを通すポリシーが無い、または **Allow** で作っている | 手順 5-3。アクションを **サービス認証** にし、アプリに割り当てる |
| 同じく **HTTP 401**、`source: Cloudflare Access` | サービストークンの ID か Secret が間違っている | `EMDASH_HEADERS` を貼り直す。ログの `EMDASH_HEADERS:` 行で文字数を確認（ID は末尾が `.access`） |
| `source: EmDash API (error code INSUFFICIENT_SCOPE)` | EmDash API トークンのスコープ不足 | 手順 6-2 で作り直し、`EMDASH_TOKEN` を入れ替える |
| `XSERVER_SSH_KEY is not a PEM private key` | 公開鍵を貼った、BEGIN・END の行を消した、PuTTY 形式 | 秘密鍵の全文を貼り直す |
| `Connection closed by <IP> port 10022` | Xserver の国外 IP 制限で SSH が拒否されている | 手順 7-4 |
| `Permission denied (publickey)` | 公開鍵が Xserver に登録されていない、ユーザー名の誤り | 手順 7-3、`XSERVER_USER` を確認 |
| ビルドが `Establishing remote connection` の後で失敗 | `CLOUDFLARE_API_TOKEN` の権限不足、`CLOUDFLARE_ACCOUNT_ID` の誤り | 手順 6-3 |
| Worker が **HTTP 503**（`Database migrations are required`） | D1 にマイグレーションが当たっていない | 手順 4-5 |
| 管理画面で公開した記事が、Worker のサイトには出るのに Xserver に出ない | 公開時に GitHub を起動する設定（10 章）が無い、トークンの期限切れ、対象コレクションに含まれていない。定期実行は当てにならない | 10 章を設定する。急ぐときは Actions の **Run workflow** |
| 10 章を設定したのに Actions が起動しない | プラグインが GitHub を呼ぶ前に止まっている。原因は Worker のログに `[plugin:github-dispatch] GitHub dispatch skipped: <理由>` か `GitHub dispatch failed` として出る | `npx wrangler tail <Worker 名>` を実行したまま記事を公開し、ログを見る。`invalid repository` なら「GitHub リポジトリ」を `owner/name` だけにする（URL を貼っていた。新しい版のプラグインは URL も受け付ける）。`missing token` ならトークン未入力、`collection not selected` なら対象コレクション、`failed` の 401・403・404 ならトークンの権限か対象リポジトリ |
| 新しく作ったページだけ Xserver で 404 | 動的ページに `getStaticPaths()` が無い | 手順 12 の注意 |
| ソースを見ても noindex が見当たらない | 長い `<style>` の後ろにあって見落としている | [9 章](#noindex-の確かめ方)の方法で検索する |
| フォームで `Your message could not be sent`、Worker のログに `CONTACT_TO must be ...`（古い版では `Resend returned HTTP 422: Invalid to field`） | `CONTACT_TO` に余計な文字（引用符、全角の `＠`、コピーで混ざった見えない文字）が入った | [15-5](#15-5-worker-の設定とデプロイ)。値をキーボードで直接入力し直す |
| フォームで `Your message could not be sent`、ログに `CONTACT_FROM is missing` | `wrangler secret put` が途中で中断して登録されなかった | `npx wrangler secret list --config workers/contact/wrangler.jsonc` で 4 つあるか確認し、足りないものを入れ直す |
| フォームで `The contact form is not available yet` | ビルド時に `CONTACT_ENDPOINT` か `TURNSTILE_SITE_KEY` が無い | GitHub Secrets を登録して公開ワークフローを実行し直す |
| `wrangler secret put` で設定ファイルが見つからないというエラー | リポジトリのフォルダ以外で実行した（`--config workers/contact/wrangler.jsonc` はリポジトリからの相対パス） | リポジトリのフォルダ（`package.json` がある場所）に移動してから実行する |

ログの読み方の詳細は README の「Cloudflare Access で 403 になるとき」と「メールフォーム」にあります。フォームの Worker のログは、`npx wrangler tail <Worker 名>` を実行したまま送信すると、その場で見られます。

---

## 14. この構成でできないこと

この構成ならではの制約です。

- **コメント**: 投稿を受け付けて保存するサーバーが無いので、静的サイトでは非表示です。必要なら外部サービスか専用の Worker が要ります。
- **サーバーで受けるフォーム**: Xserver に PHP や CGI は置きません。問い合わせは、フォーム専用の Worker で受けます（[15 章](#15-メールフォームを付ける任意)）。
- **即時反映**: 公開から反映まで Actions の実行時間（1〜2 分）がかかります。

次のものは制約ではなく、**まだ作っていないだけ**です。手を入れれば実現できます。

| 項目 | 今の状態 | 実現方法 |
| --- | --- | --- |
| 記事一覧のページ送り | 静的サイトでは全件を 1 ページに表示 | `/posts/page/2/` のようにページ番号をパスにして、ビルド時に各ページを作る |
| 入力中に候補が出る検索 | ヘッダーの検索欄は非表示。検索ページで検索する | Pagefind で、ヘッダーの欄に入力しながら候補を出す |
| サイト設定・メニュー・ウィジェットの変更の自動反映 | 記事を公開し直すか手動実行 | GitHub dispatch プラグインを拡張する |
| 検索のカテゴリ・タグ絞り込み | 無し | Pagefind のフィルター機能 |

メリット・デメリット、セキュリティ、運用の評価は [構成の評価](architecture-review.md) にまとめています。

---

## 15. メールフォームを付ける（任意）

`/contact/` の問い合わせフォームは、Xserver を静的なままにするため、送信の受け取りをフォーム専用の Worker（`workers/contact/`）に任せ、Resend でメールにします。EmDash の Worker とは別なので、Access にも穴を空けません。仕組みと確認方法の詳細は README の「メールフォーム（/contact/）」にあります。

```
/contact/（Xserver の静的ページ）
  └ JavaScript で送信 → フォーム専用 Worker（Cloudflare）
       ・Origin の確認 → 回数制限 → Turnstile の検証
       └ Resend → 受け取りアドレスにメール（Reply-To は送信者）
```

### 15-1. アドレスを決める

| 役割 | 例 | 備考 |
| --- | --- | --- |
| 受け取り（`CONTACT_TO`） | `contact@example.com` | Xserver の **メールアカウント設定**で作っておく。無いと配達できない |
| 送信元（`CONTACT_FROM`） | `contact-send@example.com` | 送信専用。メールアカウントは無くてよい |

送信元はルートドメイン（`@example.com`）で大丈夫です。Resend は SPF を `send.example.com` などのサブドメイン側に置くので、ドメイン直下の既存の SPF・MX には触りません。今のメールの送受信もそのままです。

### 15-2. Resend にドメインを登録する

1. <https://resend.com> でアカウントを作ります。
2. **Domains → Add Domain** でドメイン（例: `example.com`）を追加します。リージョンは **Tokyo** を選べます。
3. 表示される DNS レコードを控えます。2026 年 12 月時点の画面では次の 3 つでした（以前の MX・TXT 形式とは違います）。

   | 区分 | 種別 | 名前 | 内容 |
   | --- | --- | --- | --- |
   | Domain Verification（DKIM） | TXT | `resend._domainkey` | `p=MIGfMA...IDAQAB`（長い文字列） |
   | Enable Sending（SPF） | CNAME | `rsend` | `rsend-apne1.forge.rmta.net` のような値 |
   | Enable Sending（SPF） | CNAME | `send` | `send.forge.rmta.net` のような値 |

   画面では値の途中が `[...]` で省略されています。行をクリックして**全文をコピー**してください。DKIM は 1 文字欠けても認証に失敗します。

4. **「Enable receiving」は OFF のままにします。** ON にすると、ドメインの受信先（MX）を Resend に向けるよう求められ、既存のメールボックスに届かなくなる恐れがあります。フォームは送信しか使いません。

### 15-3. Xserver に DNS レコードを追加する

サーバーパネルの **DNSレコード設定** → ドメインを選ぶ → **DNSレコード追加** で、15-2 の 3 つを 1 つずつ追加します。

- ホスト名には `resend._domainkey`、`rsend`、`send` だけを入れます（`.example.com` は自動で付きます）。
- 既存のレコード（ドメイン直下の MX、SPF の TXT）は変更・削除しません。
- 反映を確かめるコマンド（PowerShell・コマンドプロンプト）:

  ```bash
  nslookup -type=TXT resend._domainkey.example.com 1.1.1.1
  nslookup -type=CNAME send.example.com 1.1.1.1
  ```

追加したら Resend の **I've added the records**（または **Verify**）を押し、**Verified** になるのを待ちます。

### 15-4. API キーと Turnstile

1. **Resend の API キー**: **API Keys → Create API Key** で、Permission **Sending access**、Domain は登録したドメインだけにします。表示された `re_...` は一度しか出ません。**チャットやメールに貼らず**、15-5 で Worker に直接登録します（このキーがあれば、そのドメインの任意のアドレス名義で送れてしまうため）。
2. **Turnstile**: Cloudflare ダッシュボード → **Turnstile → ウィジェットを追加**。ホスト名は公開サイトのドメイン（例: `example.com`）、モードは **Managed**。
   - **サイトキー**（`0x4AAAA...`）は公開してよい値です。15-6 で使います。
   - **シークレットキー**は秘密です。15-5 で Worker に直接登録します。

### 15-5. Worker の設定とデプロイ

1. `workers/contact/wrangler.jsonc` の `name`、`ALLOWED_ORIGINS`（例: `https://example.com`）、`TURNSTILE_HOSTNAMES`（例: `example.com`）を書き換えます。
2. **リポジトリのフォルダ**（`package.json` がある場所）で、秘密値を 4 つ登録します。それぞれ値の入力を求められます（入力した文字は表示されません）。初回に Worker を作るか聞かれたら `y` です。

   ```bash
   npx wrangler secret put RESEND_API_KEY --config workers/contact/wrangler.jsonc
   npx wrangler secret put TURNSTILE_SECRET_KEY --config workers/contact/wrangler.jsonc
   npx wrangler secret put CONTACT_TO --config workers/contact/wrangler.jsonc
   npx wrangler secret put CONTACT_FROM --config workers/contact/wrangler.jsonc
   ```

   | 名前 | 入力する値 |
   | --- | --- |
   | `RESEND_API_KEY` | 15-4 の `re_...` |
   | `TURNSTILE_SECRET_KEY` | 15-4 のシークレットキー |
   | `CONTACT_TO` | `contact@example.com`（**値だけ**。引用符や `CONTACT_TO=` は付けない） |
   | `CONTACT_FROM` | `My Blog お問い合わせ <contact-send@example.com>` |

   アドレスは**キーボードで直接入力**するのが確実です。コピーで引用符や全角文字、見えない文字が混ざると、送信のたびに失敗します（実際に起きました）。

3. 4 つとも入ったか確認します。`Success!` が出なかったもの（途中で中断したもの）は登録されていません。

   ```bash
   npx wrangler secret list --config workers/contact/wrangler.jsonc
   ```

4. デプロイします。表示された `https://<Worker 名>.<サブドメイン>.workers.dev` を控えます。

   ```bash
   npm run deploy:contact
   ```

5. 設定を確かめます。入力が空の送信を送り、`invalid` が返れば秘密値は揃っています（`not_configured` なら 3 に戻る）。

   ```bash
   curl -s -X POST -H "Origin: https://example.com" -F name= https://<Worker 名>.<サブドメイン>.workers.dev
   ```

### 15-6. サイトにフォームを出す

1. **GitHub Secrets** に 2 つ足します（どちらも公開してよい値）。

   | Name | 値 |
   | --- | --- |
   | `CONTACT_ENDPOINT` | 15-5 の Worker の URL |
   | `TURNSTILE_SITE_KEY` | 15-4 のサイトキー |

2. 公開ワークフローを実行します。`/contact/` にフォームが出ます（Secrets が無い間は「not available yet」と表示）。
3. 管理画面の **Menus** で `primary` にカスタム URL `/contact` を足します（次の公開で反映）。

### 15-7. 送信テストと受信確認

1. 別のターミナルで Worker のログを流しておくと、失敗したときに原因がその場でわかります。

   ```bash
   npx wrangler tail <Worker 名> --format pretty
   ```

2. `/contact/` から送信し、ボタンの横の表示を確認します。

   | 表示 | 意味 |
   | --- | --- |
   | Thanks — your message has been sent. | Resend が受け付けた。あとは受信側の確認 |
   | Your message could not be sent... | Worker か Resend で失敗。ログを見る（[13 章](#13-つまずきやすい所)） |
   | The bot check did not pass... | Turnstile の失敗。シークレットキーかホスト名を確認 |

3. 受信を確認します。Xserver のメールを **Thunderbird** で読む場合の設定です（`sv0000` はサーバーパネルに表示されるサーバー番号）。

   | | 受信サーバー | 送信サーバー |
   | --- | --- | --- |
   | プロトコル | IMAP | SMTP |
   | ホスト名 | `sv0000.xserver.jp` | `sv0000.xserver.jp` |
   | ポート | 993 | 465 |
   | 接続の保護 | SSL/TLS | SSL/TLS |
   | 認証方式 | 通常のパスワード認証 | 通常のパスワード認証 |
   | ユーザー名 | メールアドレス全体 | メールアドレス全体 |

   Thunderbird の **アカウント設定 → アカウント操作 → メールアカウントを追加** で、名前・アドレス・パスワードを入れて **手動設定** を選び、上の値を入れます。ホスト名は `nslookup -type=TXT example.com` で見える SPF の `+a:sv0000.xserver.jp` からも分かります。

4. 「[お問い合わせ] …」のメールが届くこと（迷惑メールフォルダも確認）、**返信**の宛先が送信者のアドレスになることを確かめます。Resend の **Emails** 画面では、送ったメールの状態（Delivered、Bounced など）が見られます。

> **注意**: 問い合わせの内容（名前・メールアドレス）は Cloudflare と Resend（どちらも米国の事業者）を通ります。プライバシーポリシーで説明しておいてください。Resend の無料枠（1 日 100 通程度）を超えると届かなくなるので、Worker には 1 人 3 通/分・全体 10 通/分の制限を入れてあります。送信内容はどこにも保存されません。

### 15-8. 自動返信（受付メール）

管理者宛ての送信に成功したあと、送信者に定型文の受付メールを送ります。設定は `workers/contact/wrangler.jsonc` の `vars` です。

| 設定 | 内容 |
| --- | --- |
| `AUTO_REPLY` | `"true"` で送る、`"false"` で止める |
| `AUTO_REPLY_SUBJECT` | 件名（例: `【My Blog】お問い合わせを受け付けました`） |
| `AUTO_REPLY_TEXT` | 本文。改行は `\n` で書く |

変えたら `npm run deploy:contact` で反映します。

- **フォームに入力された内容（名前・件名・本文）は受付メールに入れません。** 入れると、他人のアドレスを入力して好きな文章を送りつける道具に使われるためです。文面は定型文だけにしてください。
- 1 件の問い合わせで Resend の送信数を 2 通使います（無料枠の 1 日 100 通なら、受けられる問い合わせは 1 日 50 件）。
- 受付メールの送信に失敗しても、管理者宛てのメールが届いていれば、画面には「送信しました」と出ます（失敗はログに残ります）。
- 送信元は `CONTACT_FROM` と同じです。本文に「送信専用のため返信できない」旨を書いておきます。
- **受付メールは、フォームに入力したアドレスに届きます。**管理者の受け取りアドレス（`CONTACT_TO`）とは別です。テストのときは、両方の受信箱を確認します。

---

## 16. 公開承認を使う

Admin 以外が記事を公開・予約するには、作成者以外の Admin の承認が必要です（`plugins/approval`）。リポジトリを複製していれば、`npm run deploy` で Worker に入っています。

### 16-1. 役割を決める

| 役割（EmDash のロール） | できること |
| --- | --- |
| Admin | 承認する。承認なしでも公開できる（緊急時用） |
| Editor・Author | 記事を書き、承認されたら公開・予約する |
| Contributor | 下書きまで（公開ボタンが無い） |

自分の記事を自分で承認することはできないので、承認の運用には **Admin が 2 人以上**（または、記事を書く人を Admin 以外にする）必要です。ユーザーは管理画面の **Users** から招待します。

### 16-2. 承認の流れ

1. Editor（または Author）が記事を書いて**保存**します。
2. Admin が記事を開き、右側の **公開承認** パネルで **今の版を承認する** を押します。管理画面のプラグインの **承認待ち** ページで、承認待ちの記事の一覧が見られます。
3. Editor が **公開**（または **予約**）します。承認が無い、または承認のあとに内容を変えて保存した場合は「承認が必要です」と表示されて止まります。

- 承認は**保存済みの内容**（各フィールドとスラッグ）が対象です。編集中の内容は、保存してから承認してもらいます。承認のあとに内容を変えて保存すると、承認し直しが必要です。内容の変わらない保存では承認は外れません（「公開」ボタンは公開の直前に必ず保存するため）。
- 予約投稿は予約する時点で確かめます。予約した時刻の自動公開はそのまま通ります。
- 固定ページは対象外です。
- 公開されると、10 章の仕組みで Xserver にも自動で反映されます。

### 16-3. 確かめる

テスト用に Editor のユーザーを 1 人招待し、次を確認します。

1. Editor で記事を書いて保存し、公開しようとすると止まる。
2. Admin で承認すると、Editor が公開できる。
3. 承認のあとに Editor が内容を変えて保存すると、また止まる。何も変えずに公開すると止まらない。
4. Admin は承認なしで公開できる。

止められた公開は、Worker のログ（`npx wrangler tail <Worker 名>`）に `Publish blocked: not approved` と出ます。

---

## 参考: 公式テンプレートに足している変更

手順 3 で公式テンプレート（`npm create emdash@1.6.0 -- --template cloudflare:blog`）から作り直す場合、次を移植します。

| ファイル | 内容 |
| --- | --- |
| `astro.static.config.mjs` | Xserver 用の Astro 設定（`base`、全ページの事前生成、画像の最適化なし、`STATIC_EXPORT`） |
| `wrangler.static.jsonc` | D1・R2 を `remote: true` にした設定 |
| `static-export/xserver.mjs`、`static-export/http.mjs` | 後処理（URL の書き換え、画像の取り込み、Pagefind、noindex、`.htaccess`）と Access の診断 |
| `src/utils/static-paths.ts` | `getStaticPaths()` 用の関数と、一覧の全件表示 |
| `src/pages/posts/[slug].astro`、`pages/[slug].astro`、`category/[slug].astro`、`tag/[slug].astro` | `getStaticPaths()`、検索用の `data-pagefind-*`、コメントの非表示 |
| `src/pages/posts/index.astro` | 一覧の全件表示（`listPage`） |
| `src/pages/archives/[...period].astro` | 月別アーカイブ（新規） |
| `src/pages/search.astro` | Pagefind による検索 |
| `src/layouts/Base.astro` | ヘッダーの即時検索の非表示 |
| `plugins/github-dispatch/` と `astro.config.mjs` の登録 | 記事の公開で GitHub を起動するプラグイン |
| `.github/workflows/publish-xserver.yml` | ビルドと rsync |
| `package.json` | `build:xserver`・`deploy:contact` スクリプト、`pagefind` |
| `workers/contact/`、`src/pages/contact.astro` | メールフォーム（15 章） |
| `plugins/approval/` と `astro.config.mjs` の登録 | 公開承認（16 章） |
