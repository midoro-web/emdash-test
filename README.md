# emdash-test

EmDash で書いた投稿を静的 HTML に書き出し、エックスサーバー（Xserver）の Apache で公開するためのリポジトリです。

役割は二つに分かれています。

- **CMS** は公式の EmDash Cloudflare ブログテンプレートです。管理画面と本文の編集は Cloudflare Workers（D1 と R2）で動きます。足場は `create-emdash@1.6.0` の `cloudflare:blog` で、依存関係の EmDash は 1.6.0 です。
- **公開サイト** は `npm run build:static` が作るただの HTML / CSS / 画像です。サーバー側の実行環境は要りません。GitHub Actions がそれを `rsync --delete` で Xserver のドキュメントルートへ送ります。

管理画面は `https://<Workers のホスト>/_emdash/admin` です。読者が開く URL は Xserver 側です。

## 投稿の読み取り方

静的ビルドは、動いている EmDash の REST API を公式クライアント `emdash/client` で読みます。

```http
GET {EMDASH_URL}/_emdash/api/content/posts?status=published&limit=100&orderBy=publishedAt&order=desc
Authorization: Bearer {EMDASH_TOKEN}
```

続きがあるときはレスポンスの `nextCursor` をそのまま次のリクエストに渡します。`status=published` の一覧は公開中の本文（下書きの上書き前）を返すので、Xserver に下書きは出ません。画像は `/_emdash/api/media/file/...` などから同じビルドの中でダウンロードし、`assets/media/` に置きます。トークンは EmDash のホストにだけ付け、別ドメインの画像 URL には送りません。

本文は Portable Text（見出し、リスト、強調、リンク、画像、コード、表）を HTML にします。配列ではなく Markdown 文字列で返ってきた場合も読めるようにしてあります。`htmlBlock` の生 HTML とスクリプトは実行せず、エスケープして表示します。

### 選ばなかった方法

| 方法 | 見送りにした理由 |
| --- | --- |
| D1 を CI から直接読む | Cloudflare のトークンと、EmDash 内部のテーブル形に依存します。スキーマが変わると書き出しが黙って壊れます。 |
| `emdash site export` のサイトパッケージ | サイト全体のスナップショットには向いていますが、管理者スコープが必要で、投稿の公開のたびにパッケージを展開するより重いです。 |
| Workers 上の公開 HTML をスクレイプする | テーマのマークアップが変わると壊れます。API の方が契約として安定しています。 |
| Astro の `output: "server"` をそのまま Apache に置く | Workers 用のサーバービルドであり、Apache では動きません。 |

API 方式の弱点は、書き出しの瞬間に Workers が応答している必要があることです。止まっていると CI は失敗し、古いファイルを消してサンプルで上書きすることはしません（`EMDASH_REQUIRE_API=1`）。ローカルで URL を空にすると、同梱のサンプル記事でビルドできます。

`EMDASH_CONTENT_FILE` に API と同じ形の JSON を渡すと、そのファイルだけを使います。通信なしで中身を確認したいときに使います。

## ローカルで動かす

Node.js 22 以降が必要です。

```bash
npm install
cp .env.example .env
npx emdash secrets generate
```

表示された鍵を `.env` の `EMDASH_ENCRYPTION_KEY` に入れます。この値は Git に入れないでください。プラグインの秘密値（GitHub トークンなど）を暗号化するために使います。

CMS を起動します。

```bash
npm run dev
```

ブラウザで <http://localhost:4321/_emdash/admin> を開くと初期設定です。サイト名と管理者を入れ、テンプレートのサンプル記事を入れるかどうか選べます。公開サイトは <http://localhost:4321> です。

静的 HTML だけを試すときは、URL を空のまま次を実行します。

```bash
npm run build:static
```

出力は `dist-static/` です。一覧、`posts/<slug>/index.html`、CSS、サンプルの表紙画像、`.htaccess` が入ります。API から書き出すときは、固定ページ（`pages/<slug>/`）、公開記事が使っているカテゴリとタグの一覧（`category/<slug>/`・`tag/<slug>/`）も作ります。ヘッダーのナビゲーションは EmDash の `primary` メニューです（カスタム URL、記事、固定ページ、分類へのリンクに対応。書き出していないページを指す項目は出しません）。どれも `content:read` で読めます。確認用の簡易サーバー例:

```bash
python3 -m http.server 4173 --directory dist-static
```

本番の記事で書き出すときは `.env` に次を足します。トークンは管理画面の **Settings → API Tokens** で作り、スコープは `content:read` です。サイト名を API から取りたいときは `settings:read` も付けます。無くても `SITE_TITLE` で足ります。メディアファイルの配信 URL は認証なしで読める想定です。

```bash
EMDASH_URL=https://cms.example.com
EMDASH_TOKEN=ec_pat_...
SITE_URL=https://example.com
npm run build:static
```

localhost でトークンなしの開発バイパスを使う場合は、EmDash を起動したうえで `EMDASH_URL=http://localhost:4321` だけを渡します。

Cloudflare Access のうしろにあるときは、EmDash CLI と同じ形式で追加ヘッダーを渡します。

```bash
EMDASH_HEADERS="CF-Access-Client-Id: xxxxxxxx.access
CF-Access-Client-Secret: ..."
```

`CF-Access-Client-Id` はサービストークンの Client ID で、末尾が `.access` です。行の区切りは LF・CRLF のどちらでもよく、GitHub Secrets に1行で貼った場合の `\n`（バックスラッシュと n）も区切りとして読みます。前後の空白と値を囲む引用符は取り除きます。ビルドログには、読み取ったヘッダー名と値の文字数だけを出します（値そのものは出しません）。

### Cloudflare Access で 403 になるとき

API が 401・403 を返すかリダイレクトされると、ビルドはステータス、`cf-mitigated`・`cf-ray`・`server`・`content-type`・`location` などのレスポンスヘッダー、本文の先頭 400 文字、そして発生元の推定（`source:` 行）を出力します。

- `source: Cloudflare Access ...`（`cf-mitigated` か `cf-access-domain` ヘッダーがある、本文が `aud`・`ray_id` を含む JSON、Access のエラーページ、`*.cloudflareaccess.com` へのリダイレクト）: リクエストは Worker に届いていません。下の Access 側の設定を確認します。
- `source: EmDash API ...`（JSON の `error.code` がある）: Access は通過しています。`EMDASH_TOKEN` の有効期限とスコープ（`content:read`）を確認します。

Access 側の確認手順（Cloudflare One → **Access → Applications** で Worker のホスト名のアプリを開く）:

1. **Policies** に、Action が **Service Auth** のポリシーがあること。Action が **Allow** のポリシーはブラウザのログイン（IdP）用で、サービストークンだけのリクエストは通しません。
2. その Service Auth ポリシーの Include に **Service Token** → `emdash-test-github-actions` を指定していること。`Emails: production@cyujo.com` の Allow ポリシーとは別に足します。
3. ポリシーがそのアプリに割り当てられていること（再利用ポリシーを作っただけでは効きません）。
4. サービストークンをローテーションしたら、GitHub Secrets の `EMDASH_HEADERS` の `CF-Access-Client-Secret` も新しい値に更新すること。Client ID はローテーションで変わりません。
5. 手元で確かめるときは次を実行します。応答に `cf-access-domain` ヘッダーがあるか、本文が `"aud"` を含む JSON（`Unauthorized. You don't have permission ...`）なら Access で止まっています。`{"data": ...}` か `{"error": {"code": ...}}` なら Access は通過して EmDash が応答しています。

```bash
curl -sS -D - -o - \
  -H "CF-Access-Client-Id: $CF_ID" -H "CF-Access-Client-Secret: $CF_SECRET" \
  -H "Authorization: Bearer $EMDASH_TOKEN" \
  "https://emdash-test.emdash-cyujo.workers.dev/_emdash/api/content/posts?limit=1" | head -c 1200
```

## Cloudflare へ CMS を出す

静的サイトのデプロイとは別です。D1 データベース `emdash-test`（`database_id` は `wrangler.jsonc` に記入済み、リージョンは APAC）と R2 バケット `emdash-test-media` は、所有者の Cloudflare アカウントに既にあります。`npm run deploy` はその既存のデータベースとバケットに結び付きます。スキーマ自体は適用しません。

```bash
npx wrangler login
npm run deploy
```

`npm run deploy` は Worker を更新するだけで、D1 のスキーマは適用しません。EmDash 1.6.0 の既定（`migrations.runtime: "auto"`）は、デプロイ後の最初のリクエストでマイグレーションを掛けようとします。Workers の1リクエストでは、マイグレーションが多いときやロックが残ったときに適用をやめ、次の本文で **HTTP 503** を返します。

```text
Database migrations are required. Apply the deployment migration manifest and retry.
```

このときは、ビルドが書いた `.emdash/migrations.json` を `emdash migrate` でリモートの D1 に適用します。`wrangler login` の OAuth は使われません。別の API トークンが必要です。

1. Cloudflare の **My Profile → API Tokens → Create Token → Custom token** で、アカウント権限 **D1: Edit** のトークンを作ります。値は Git に入れません。
2. PowerShell でリポジトリのフォルダを開き、アカウント ID を確認します。`npx wrangler whoami` の Account ID です。

```powershell
npm install
npm run build
npx wrangler whoami
$env:CLOUDFLARE_ACCOUNT_ID = "<whoami の Account ID>"
$env:CLOUDFLARE_API_TOKEN = "<D1 Edit の API トークン>"
# emdash migrate は .env を読まない。このセッションの環境変数として渡す。
npm run migrate:remote:status
npm run migrate:remote
```

`npm run migrate:remote` は対象を表示し、`Apply EmDash migrations to <account>/emdash-test/a228d2fd-f634-475b-88ec-3001cb381203? [y/N]` と聞きます。アカウントとデータベース UUID がそれなら `y` を入力します。プロンプトが出ず、`--expected-target-fingerprint` を求められたときは、同じコマンドを `npx` で直接実行します。

```powershell
npx emdash migrate --wrangler-config wrangler.jsonc
```

適用後に確認します。終了コード 0 なら、Worker を再デプロイしなくても数十秒以内にページが返ります。

```powershell
npm run migrate:remote:check
```

`migrate:remote:status` が `Migration lock: held since ... (id <数字>)` と出した場合、失敗した適用がロックを残しています。マイグレーションが動いていないことを確認してから、表示された id で引き継ぎます。

```powershell
npx emdash migrate --take-over-lock <id> --wrangler-config wrangler.jsonc
```

手順の詳細は [Deploy to Cloudflare](https://docs.emdashcms.com/deployment/cloudflare/) と [Manage core database migrations](https://docs.emdashcms.com/deployment/core-migrations/) です。本番の `EMDASH_ENCRYPTION_KEY` は `npx wrangler secret put EMDASH_ENCRYPTION_KEY` で Workers に置きます。ローカルの `.env` と同じ鍵にしておくと、保存済みのプラグイン秘密値を復号できます。

このリポジトリの GitHub Actions は Workers へはデプロイしません。Workers への更新は `npm run deploy` です。EmDash を上げたあとに同じ 503 が出たら、もう一度 `npm run build` してから `npm run migrate:remote` を実行します。

## Xserver に SSH 鍵を登録する

1. パスフレーズなしの鍵を作ります。公開鍵だけをサーバーに置き、秘密鍵は GitHub にだけ置きます。

   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/xserver_emdash -C "github-actions-emdash" -N ""
   ```

2. エックスサーバーのサーバーパネルで **SSH設定** を開き、SSH を有効にします。`~/.ssh/xserver_emdash.pub` の中身を公開鍵として登録します。
3. 接続先は通常、ホストが `サーバーID.xsrv.jp`、ユーザーがサーバー ID、ポートが **10022** です。

   ```bash
   ssh -p 10022 -i ~/.ssh/xserver_emdash サーバーID@サーバーID.xsrv.jp
   ```

4. ログインしたらドキュメントルートを確認します。ドメイン直下なら次の形です。

   ```bash
   pwd
   ls ~/example.com/public_html
   ```

   絶対パスは `/home/サーバーID/example.com/public_html` のようになります。このパスを `XSERVER_DEPLOY_PATH` にします。`~` から書くより、`pwd` で見た絶対パスの方が確実です。

`rsync --delete` は、そのディレクトリの中でビルドに無いファイルを消します。他のサイトや残しておきたいファイルがあるディレクトリは指定しないでください。消したくない名前があるときは、カンマ区切りで `XSERVER_RSYNC_EXCLUDES` に書けます（例: `.user.ini,backup`）。

## GitHub Secrets

リポジトリの **Settings → Secrets and variables → Actions** に置きます。値そのものはこのリポジトリにコミットしません。

必須:

| Secret | 内容 |
| --- | --- |
| `XSERVER_HOST` | SSH ホスト。例: `sv12345.xsrv.jp` |
| `XSERVER_USER` | SSH ユーザー。通常はサーバー ID |
| `XSERVER_SSH_KEY` | 秘密鍵の PEM 全体（`-----BEGIN ... PRIVATE KEY-----` から終わりまで）。パスフレーズなし |
| `XSERVER_DEPLOY_PATH` | 配置先ディレクトリ。例: `/home/sv12345/example.com/public_html` |
| `EMDASH_URL` | Workers 上の EmDash のオリジン。例: `https://cms.example.com` |
| `EMDASH_TOKEN` | API トークン。`content:read` |

任意:

| Secret | 内容 | 空のとき |
| --- | --- | --- |
| `XSERVER_PORT` | SSH ポート | `10022` |
| `XSERVER_RSYNC_EXCLUDES` | 消さないファイル名。カンマ区切り | なし |
| `EMDASH_COLLECTION` | 書き出すコレクション | `posts` |
| `EMDASH_PAGES_COLLECTION` | 固定ページのコレクション。空にすると書き出さない | `pages` |
| `EMDASH_MENU` | ヘッダーに使うメニュー名。空にすると「投稿」へのリンクだけ | `primary` |
| `EMDASH_HEADERS` | 追加リクエストヘッダー。改行区切りの `名前: 値` | なし |
| `SITE_TITLE` | 静的サイトのタイトル | API のサイト名、それも無ければ「ノート」 |
| `SITE_DESCRIPTION` | 説明文 | API のタグライン |
| `SITE_URL` | 公開 URL。サブディレクトリも含めてよい。例: `https://test-cyujo.com/emdash-test` | sitemap と RSS は作らない |
| `SITE_LANG` | HTML の言語 | `ja` |
| `SITE_TIMEZONE` | 日付のタイムゾーン | `Asia/Tokyo` |
| `SITE_ALLOW_INDEXING` | `1` で検索エンジンに公開する。未設定の間は全ページに `noindex` を付け、`.htaccess` で `X-Robots-Tag: noindex, nofollow` も返す（RSS・画像も対象）。本公開のときに GitHub Secrets に `1` を設定する | 未設定（noindex） |
| `SITE_BASE` | ドメイン直下でないときの URL パス。例: `/emdash-test` | ドメイン直下 |

`EMDASH_URL` または `EMDASH_TOKEN` が空のまま Actions が走ると、ビルドは失敗します。サンプル記事で本番ディレクトリを上書きしないためです。

## デプロイが走るタイミング

ワークフローは `.github/workflows/publish-xserver.yml` です。

- `main` への push
- Actions タブからの **Run workflow**（`workflow_dispatch`）
- `repository_dispatch` の event type `emdash-publish`
- 毎日 2 回（日本時間の 3:00 と 15:00）。フックを外しても、その日のうちに公開されます

同時に二つの rsync が走らないよう、実行中のジョブが終わるまで次を待ちます。

### 投稿の公開で起動する

同梱のネイティブプラグイン `plugins/github-dispatch` を、CMS の `astro.config.mjs` から登録してあります。`content:afterPublish` と `content:afterUnpublish` で GitHub を呼びます。下書きの保存では呼びません。対象コレクションの初期値は `posts` です。

Workers へデプロイしたあと、管理画面のプラグイン設定 **GitHub dispatch** を開きます。

- **GitHub リポジトリ:** `midoro-web/emdash-test`
- **GitHub トークン:** 下のどちらか
- **起動方法:** `workflow_dispatch`（初期値）

トークンは fine-grained personal access token で、このリポジトリに対する **Actions: Read and write** があれば `workflow_dispatch` を呼べます。`repository_dispatch` に切り替える場合は、プライベートリポジトリなら classic PAT の `repo` スコープ（公開リポジトリなら `public_repo`）が必要です。トークンは EmDash の設定に保存すると `EMDASH_ENCRYPTION_KEY` で暗号化されます。フォームを空にする場合は、Workers の秘密値でも足ります。

```bash
npx wrangler secret put GITHUB_DISPATCH_TOKEN
npx wrangler secret put GITHUB_DISPATCH_REPOSITORY
```

`GITHUB_DISPATCH_REPOSITORY` の値は `midoro-web/emdash-test` です。トークンもリポジトリも無いときは、公開そのものは成功し、プラグインは何も呼びません。その間はスケジュールが拾います。

プラグインを使わず、手元から同じ起動をする例です。

```bash
curl -X POST \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  https://api.github.com/repos/midoro-web/emdash-test/actions/workflows/publish-xserver.yml/dispatches \
  -d '{"ref":"main","inputs":{"action":"publish","collection":"posts"}}'
```

`repository_dispatch` にする場合:

```bash
curl -X POST \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/midoro-web/emdash-test/dispatches \
  -d '{"event_type":"emdash-publish","client_payload":{"collection":"posts","action":"publish"}}'
```

EmDash には公開後のフック `content:afterPublish` があります。デモ用の `@emdash-cms/plugin-webhook-notifier` は保存・削除・アップロード向けで、GitHub の認証ヘッダーまでは面倒を見ません。そのため、このリポジトリでは公開と非公開だけを GitHub の API に渡すプラグインを同梱しています。

## 静的サイトの形

`dist-static/` の中身が、そのままドキュメントルートになります。

| パス | 内容 |
| --- | --- |
| `index.html` | 投稿一覧 |
| `posts/index.html` | 同じ一覧 |
| `posts/<slug>/index.html` | 個別ページ |
| `assets/site.css` | スタイル |
| `assets/media/` | ダウンロードした画像 |
| `404.html` | 不明な URL |
| `.htaccess` | UTF-8、ディレクトリ一覧の無効化、404 |
| `sitemap.xml` / `rss.xml` | `SITE_URL` があるときだけ |

`https://test-cyujo.com/emdash-test/` のようにサブディレクトリで公開するときは、配置先 `XSERVER_DEPLOY_PATH` をそのディレクトリ（例: `/home/<サーバーID>/test-cyujo.com/public_html/emdash-test`）にし、次を設定します。

```bash
SITE_BASE=/emdash-test
SITE_URL=https://test-cyujo.com/emdash-test
```

リンク、CSS、画像は `/emdash-test/...` になります。`.htaccess` の `ErrorDocument` はドメインのドキュメントルートからのパス `/emdash-test/404.html` です。`SITE_URL` がすでにそのパスを含んでいても、canonical、sitemap、RSS では繰り返しません。

## コマンド

| コマンド | 用途 |
| --- | --- |
| `npm run dev` | CMS の開発サーバー |
| `npm run build` | Workers 向けの Astro ビルド |
| `npm run deploy` | Workers へデプロイ |
| `npm run build:static` | Apache 向けの静的 HTML |
| `npm test` | 静的書き出しと GitHub 起動リクエストのテスト |

## うまくいかないとき

- **Actions がサンプルを本番に置いた** ことは、`EMDASH_REQUIRE_API=1` のため起きない想定です。URL かトークンが空ならジョブは rsync の前に失敗します。
- **SSH は通るが rsync で失敗する** ときは、サーバーに `rsync` があるか、`XSERVER_DEPLOY_PATH` が実在するディレクトリかを確認します。
- **鍵が拒否される** ときは、登録したのが `.pub` ではなく、Secret に入れたのが秘密鍵かを確認します。パスフレーズ付きの鍵は Actions では使えません。
- **画像だけ CMS の URL のまま** なのは、ダウンロードに失敗したときです。ログに URL とステータスが出ます。ページ自体は出力します。
- **公開したのに Xserver が古いまま** なときは、プラグインのログ（トークン未設定で skip していないか）と、Actions の実行履歴を見ます。スケジュールは日本時間の 3:00 と 15:00 です。
