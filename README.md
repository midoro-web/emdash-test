# emdash-test

EmDash で書いた投稿を、Astro テンプレートのまま静的 HTML にして、エックスサーバー（Xserver）の Apache で公開するためのリポジトリです。

役割は二つに分かれています。

- **CMS** は公式の EmDash Cloudflare ブログテンプレートです。管理画面と本文の編集は Cloudflare Workers（D1 と R2）で動きます。足場は `create-emdash@1.6.0` の `cloudflare:blog` で、依存関係の EmDash は 1.6.0 です。
- **公開サイト** は、同じ Astro テンプレート（`src/`）を `npm run build:xserver` で静的 HTML にしたものです。サーバー側の実行環境は要りません。GitHub Actions がそれを `rsync --delete` で Xserver へ送ります。

見た目や構成を変えるときは `src/` の Astro テンプレートを直して push します。Worker（`npm run deploy`）と Xserver（Actions）の両方が同じテンプレートを使います。

管理画面は `https://<Workers のホスト>/_emdash/admin` です。読者が開く URL は Xserver 側です。

同じ構成を別のサイトでゼロから作るときは、[構築マニュアル](docs/setup-manual.md)を上から順に進めてください。採用の判断や運用上の注意（メリット・デメリット、セキュリティ）は [構成の評価](docs/architecture-review.md) にあります。

## 静的ビルドの仕組み

`npm run build:xserver` は二段です。

1. `astro build --config astro.static.config.mjs`
   - `astro.config.mjs` を土台に、`base`（`SITE_BASE`、既定 `/emdash-test`）を付け、`src/pages` の全ページをビルド時に事前生成します。EmDash が自動で追加する管理画面と API のルートは対象外です。
   - 事前生成は workerd で動き、`wrangler.static.jsonc` の `remote: true` の D1 と R2 を通して**本番のデータベースを読みます**。そのため Cloudflare の API トークン（CI）か `wrangler login`（手元）が必要です。読むのは公開中の内容だけで、下書きは出ません。
   - 動的ページ（記事、固定ページ、カテゴリ、タグ、月別アーカイブ）は `src/utils/static-paths.ts` の `getStaticPaths()` でページを列挙します。Worker のビルドはこれを無視します。
   - `import.meta.env.STATIC_EXPORT` が真になり、テンプレートはコメント欄と、ヘッダーの即時検索を出しません。一覧ページはページ送りの代わりに全件を1ページに出します。
   - 画像の最適化は行いません（画像が Cloudflare Access の内側にあり、ビルドから取得できないため）。
2. `node static-export/xserver.mjs`（後処理）
   - ルートから書かれたリンク（テンプレート、CMS のメニュー、本文）と、RSS・OGP・canonical の絶対 URL を `SITE_BASE` 配下に書き換えます。管理画面へのリンクは `EMDASH_URL` に向けます。
   - `/_emdash/api/media/file/*` の画像を Worker から（Access のサービストークン付きで）ダウンロードし、`media/` に置きます。Astro の `/_image?href=...` も同じファイルに向けます。
   - Pagefind で記事と固定ページの本文（`data-pagefind-body`）の検索用索引を `pagefind/` に作ります。検索ページはブラウザ内でこの索引を引きます。
   - 公開ページが読み込まない管理画面用の JS（約 19MB）を削除し、`.htaccess` を書き出します。
   - `SITE_ALLOW_INDEXING=1` が無い間は、全ページに `noindex` を付け、`.htaccess` で `X-Robots-Tag: noindex, nofollow` を返します。

出力は `dist-xserver/client<SITE_BASE>/`（例: `dist-xserver/client/emdash-test/`）で、この中身がそのまま配置先になります。

### 静的サイトで動かないもの

- コメント（投稿を受け取るサーバーが無いため非表示）
- 管理画面のプレビューやビジュアル編集（Worker 側で使う）
- 記事の公開から反映までは Actions の実行時間（1〜2 分）がかかる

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

Xserver 向けの静的ビルドを手元で試すときは、`npx wrangler login` 済みの状態で次を実行します。本番の D1 を読みます。

```bash
npm run build:xserver
python3 -m http.server 4173 --directory dist-xserver/client
```

<http://localhost:4173/emdash-test/> で確認できます。`EMDASH_URL` などが空だと画像だけが欠けます（CI では失敗にします）。画像も取り込むときは、環境変数で次を渡します。トークンは管理画面の **Settings → API Tokens** で作り、スコープは `content:read` です。

```bash
EMDASH_URL=https://emdash-test.emdash-cyujo.workers.dev
EMDASH_TOKEN=ec_pat_...
EMDASH_HEADERS="CF-Access-Client-Id: ...
CF-Access-Client-Secret: ..."
```

Worker が Cloudflare Access のうしろにあるので、画像のダウンロードには EmDash CLI と同じ形式の追加ヘッダー（サービストークン）が要ります。

```bash
EMDASH_HEADERS="CF-Access-Client-Id: xxxxxxxx.access
CF-Access-Client-Secret: ..."
```

`CF-Access-Client-Id` はサービストークンの Client ID で、末尾が `.access` です。行の区切りは LF・CRLF のどちらでもよく、GitHub Secrets に1行で貼った場合の `\n`（バックスラッシュと n）も区切りとして読みます。前後の空白と値を囲む引用符は取り除きます。ビルドログには、読み取ったヘッダー名と値の文字数だけを出します（値そのものは出しません）。

### Cloudflare Access で 403 になるとき

画像のダウンロードが 401・403 を返すと、ビルドはステータス、`cf-mitigated`・`cf-ray`・`server`・`content-type`・`location` などのレスポンスヘッダー、本文の先頭 400 文字、そして発生元の推定（`source:` 行）を出力します。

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
| `CLOUDFLARE_API_TOKEN` | ビルド中に本番の D1 と R2 を読むためのトークン。アカウント権限 **D1: Edit**、**Workers R2 Storage: Edit**、**Workers Scripts: Edit**（リモートバインディングが一時的な Worker を使うため） |
| `CLOUDFLARE_ACCOUNT_ID` | `npx wrangler whoami` の Account ID |
| `EMDASH_URL` | Workers 上の EmDash のオリジン。画像のダウンロード元。例: `https://emdash-test.emdash-cyujo.workers.dev` |
| `EMDASH_TOKEN` | API トークン。`content:read` |
| `EMDASH_HEADERS` | Cloudflare Access のサービストークン。改行区切りの `名前: 値`（`CF-Access-Client-Id` と `CF-Access-Client-Secret`） |
| `SITE_URL` | 公開 URL。サブディレクトリも含めてよい。例: `https://test-cyujo.com/emdash-test` |

任意:

| Secret | 内容 | 空のとき |
| --- | --- | --- |
| `XSERVER_PORT` | SSH ポート | `10022` |
| `XSERVER_RSYNC_EXCLUDES` | 消さないファイル名。カンマ区切り | なし |
| `SITE_BASE` | ドメイン直下でないときの URL パス。例: `/emdash-test`。`/` でドメイン直下 | ドメイン直下 |
| `SITE_ALLOW_INDEXING` | `1` で検索エンジンに公開する。未設定の間は全ページに `noindex` を付け、`.htaccess` で `X-Robots-Tag: noindex, nofollow` も返す（RSS・画像も対象）。本公開のときに `1` を設定する | 未設定（noindex） |

サイト名、タグライン、メニュー、ウィジェットは管理画面の設定がそのまま使われます。以前の `SITE_TITLE`・`SITE_DESCRIPTION`・`SITE_LANG`・`SITE_TIMEZONE`・`EMDASH_COLLECTION` などの Secrets は使わなくなりました。

`CLOUDFLARE_API_TOKEN`・`EMDASH_URL`・`SITE_URL` が空のまま Actions が走ると、rsync の前に失敗します。D1 に届かないとき、画像を取得できないときも同じです。中途半端なサイトで公開中のファイルを消さないためです。

## デプロイが走るタイミング

ワークフローは `.github/workflows/publish-xserver.yml` です。

- `main` への push
- Actions タブからの **Run workflow**（`workflow_dispatch`）
- `repository_dispatch` の event type `emdash-publish`
- 毎日 2 回（日本時間の 3:00 と 15:00）。フックを外しても、その日のうちに公開されます
- 同期の確認（`.github/workflows/sync-check.yml`）が、ずれを見つけたとき

同時に二つの rsync が走らないよう、実行中のジョブが終わるまで次を待ちます。Xserver への SSH 接続（`ssh-keyscan`）と `rsync` は、一時的に失敗したときに最大 3 回までやり直します。それでも main の実行が「Publish to Xserver」で落ちたときは、`publish-rerun.yml` が 1 分待ってから、失敗したジョブを新しい実行環境（多くの場合は別の IP）でやり直します（1 回の実行につき 2 回まで）。実行環境は 1 回のジョブの間ずっと同じ IP を使うので、Xserver がその IP に応答しないと、ジョブの中のやり直しでは直らないためです。ビルドの失敗はやり直しません。落ちたときのログには実行環境の IP（`runner IP: …`）が出るので、続くようなら時刻と一緒に Xserver に問い合わせます。

### 同期の確認（sync-check）

ビルドの最初に、公開中の記事・固定ページと、それぞれの公開中の版（`liveRevisionId`）を記録し、サイトに `build-info.json` として出します（`static-export/sync.mjs snapshot`）。`sync-check.yml` は定期的にこれを EmDash の今の公開状態と照合し（`npm run check:sync`）、公開・更新・非公開のずれがあれば公開ワークフローを起動し直します。

- 30 分ごとに、Cloudflare の Cron で動く小さな Worker（`workers/sync-trigger/`）が `workflow_dispatch` で起動します。GitHub の定期実行（schedule）は混雑時に遅れたり飛ばされたりして、数時間〜半日おきになることがあったためです。ワークフロー自身の schedule（毎時 17 分と 47 分）は、Worker が止まったときの予備として残しています。すぐに確かめたいときは Actions から手動で実行します。
- Worker の設定: このリポジトリだけに限った fine-grained token（権限は **Actions: Read and write**）を作り、secret に入れてデプロイします。起動した実行の失敗通知は、トークンを作った人に届きます。

  ```bash
  npx wrangler secret put GITHUB_TOKEN --config workers/sync-trigger/wrangler.jsonc
  npm run deploy:sync-trigger
  ```

  動いているかは、Actions の **Check Xserver is in sync** に 30 分ごとの `workflow_dispatch` の実行が並ぶことで確かめます。並ばないときは `npx wrangler tail --config workers/sync-trigger/wrangler.jsonc` でログを見ます（`GitHub refused to start ...` ならトークンの期限・権限を確認）。
- 公開の通知が届かなかった、ビルドが失敗した、ビルド中に別の記事が公開された、のどれでも、次の確認でずれとして見つかります。
- main の直近 2 回の公開ワークフローが続けて失敗しているときは、起動し直さずに確認のジョブを失敗させます（失敗し続けるビルドを確認のたびに繰り返さないため。GitHub から失敗の通知が届きます）。main 以外のブランチでの実行は数えません。
- サイト設定・メニュー・ウィジェットの変更は照合の対象外です。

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

## メールフォーム（/contact/）

Xserver は静的ファイルのまま、送信の受け取りだけをフォーム専用の Worker（`workers/contact/`）が行います。EmDash の Worker とは別で、Access にも穴を空けません。

```
/contact/（Xserver の静的ページ）
  └ JavaScript で送信 → フォーム専用 Worker
       ・Origin の確認（ALLOWED_ORIGINS）
       ・回数制限（1 人 3 通/分、全体 10 通/分）
       ・Turnstile の検証（発行元のホスト名も確認）
       └ Resend → CONTACT_TO にメール（Reply-To は送信者）
```

- 送信内容は保存しません。届くのはメールだけです。
- 管理者宛てのメールに返信すると、送信者のアドレスに届きます（Reply-To）。
- 管理者宛ての送信に成功したあと、送信者に**定型文の受付メール（自動返信）**を送ります。文面は `workers/contact/wrangler.jsonc` の `AUTO_REPLY_SUBJECT`・`AUTO_REPLY_TEXT` で変えられ、`AUTO_REPLY` を `"false"` にすると止まります。他人のアドレスに送る踏み台にされないよう、**フォームに入力された内容（名前・件名・本文）は受付メールに入れません**。1 件の問い合わせで Resend の送信数を 2 通使います。注意点は [構成の評価](docs/architecture-review.md) の「問い合わせの自動返信（受付メール）の注意」にあります。
- Worker のログには、送信ごとに `Contact message sent`・`Auto-reply sent`（Resend の送信 ID 付き）、ボット除けで捨てたときは `Dropped a submission with the hidden field filled.` が出ます。
- 人の目に見えない入力欄（ボット除け）に入力があった送信は、成功したふりをして捨てます。
- `/contact/` は、ビルド時に `PUBLIC_CONTACT_ENDPOINT` と `PUBLIC_TURNSTILE_SITE_KEY` があるときだけフォームを出します。無いときは「準備中」と表示します。

### 設定

1. **Resend**: アカウントを作り、**Domains** で送信元のドメインを追加します。表示された DNS レコード（2026 年 12 月時点では DKIM の TXT `resend._domainkey` と、SPF 用の CNAME `rsend`・`send`）を、ドメインの DNS（Xserver ならサーバーパネルの **DNSレコード設定**）に追加し、Verified になるのを待ちます。SPF はサブドメイン側に置かれるので、送信元がルートドメイン（`@example.com`）でも既存の SPF・MX には影響しません。**Enable receiving は OFF のまま**にします（ON にすると受信先の MX の変更を求められる）。**API Keys** で、**Sending access** のキーを作ります。
2. **Turnstile**: Cloudflare ダッシュボードの **Turnstile → ウィジェットを追加** で、ホスト名に公開サイトのドメイン（例: `test-cyujo.com`）を入れ、モードは **Managed** にします。サイトキーとシークレットキーを控えます。
3. **Worker**: `workers/contact/wrangler.jsonc` の `ALLOWED_ORIGINS`（例: `https://test-cyujo.com`）と `TURNSTILE_HOSTNAMES` を公開サイトに合わせ、秘密値を入れてデプロイします。

   ```bash
   npx wrangler secret put RESEND_API_KEY --config workers/contact/wrangler.jsonc
   npx wrangler secret put TURNSTILE_SECRET_KEY --config workers/contact/wrangler.jsonc
   npx wrangler secret put CONTACT_TO --config workers/contact/wrangler.jsonc
   npx wrangler secret put CONTACT_FROM --config workers/contact/wrangler.jsonc
   npm run deploy:contact
   ```

   `CONTACT_TO` は受け取るアドレス（複数ならカンマ区切り）、`CONTACT_FROM` は Resend で認証したドメインの送信元（例: `My Blog <noreply@send.example.com>`）です。デプロイ後に表示される `https://emdash-test-contact.<サブドメイン>.workers.dev` が送信先です。

4. **GitHub Secrets**: `CONTACT_ENDPOINT`（3 の URL）と `TURNSTILE_SITE_KEY`（2 のサイトキー）を登録し、公開ワークフローを実行します。
5. **メニュー**: 管理画面の **Menus** で `primary` に、カスタム URL `/contact` の項目を足します。

### 確認

`/contact/` から送信し、`CONTACT_TO` に「[お問い合わせ] …」のメールが届くこと、そのメールに返信すると送信者のアドレス宛てになることを確かめます。送れないときは `npx wrangler tail --config workers/contact/wrangler.jsonc` で Worker のログを見ます。

| 画面の表示・ログ | 原因 |
| --- | --- |
| The contact form is not available yet | ビルド時に `CONTACT_ENDPOINT` か `TURNSTILE_SITE_KEY` が無い |
| Your message could not be sent（ブラウザのコンソールに CORS エラー） | `ALLOWED_ORIGINS` が公開サイトの Origin と一致していない |
| The bot check did not pass | Turnstile のシークレットキーの誤り、またはウィジェットのホスト名と `TURNSTILE_HOSTNAMES` の不一致 |
| ログに `Contact form is not configured: ... is missing` | Worker の秘密値が足りない |
| ログに `CONTACT_TO must be ...` / `CONTACT_FROM must be ...` | 秘密値の書式の誤り（引用符、全角の `＠`、コピーで混ざった文字など）。`wrangler secret put` で値だけを入力し直す |
| ログに `Resend returned HTTP 422: Invalid \`to\` field` | 同上（書式チェックより前の版で起きたもの） |
| ログに `Resend returned HTTP 403` など | API キーの誤り、送信元ドメインが未認証、`CONTACT_FROM` のドメインが認証済みのものと違う |

## 公開承認（plugins/approval）

Admin 以外が記事（posts）を公開・予約するには、**作成者以外の Admin による承認**が必要です。同梱のネイティブプラグイン `plugins/approval` を `astro.config.mjs` から登録してあります。

| 操作する人 | 公開・予約 |
| --- | --- |
| Admin | 承認なしで公開・予約できる（緊急時用） |
| Editor・Author | 今の版が、作成者以外の Admin に承認されていれば公開・予約できる。無ければ「この記事は Admin の承認が必要です」と表示されて止まる |
| Contributor | もともと公開できない（下書きまで） |

- 承認は**保存済みの内容**（各フィールドとスラッグ）に対して記録します。承認のあとに内容を変えて保存すると承認は無効になり、承認し直しが必要です。内容の変わらない保存では承認は外れません（管理画面の「公開」は、公開の直前に必ず保存するため）。
- 予約投稿は予約する時点で確かめるので、予約した時刻の自動公開はそのまま通ります。
- 固定ページ（pages）は対象外です。
- 記事の編集画面の右側に **公開承認** パネルが出ます。Admin（作成者以外）には「今の版を承認する」「承認を取り消す」のボタンが出ます。
- 管理画面のプラグインの **承認待ち** ページに、承認されていない下書き・未公開の変更の一覧が出ます。
- 承認の記録はプラグインの保存領域（D1）に残ります。照合の方式を変えたため、1.1.0 より前に付けた承認は無効です。承認し直してください。止められた公開は Worker のログに `Publish blocked: not approved` と出ます。
- プラグインは Worker の中で動くので、変更したら `npm run deploy` が必要です。

## 静的サイトの形

`dist-xserver/client<SITE_BASE>/` の中身が、そのまま配置先になります。ページは Astro テンプレート（`src/pages`）と同じです。

| パス | 内容 |
| --- | --- |
| `index.html` | トップ（注目記事と最新の投稿） |
| `posts/index.html` | 全記事の一覧 |
| `posts/<slug>/index.html` | 記事 |
| `pages/<slug>/index.html` | 固定ページ |
| `category/<slug>/`・`tag/<slug>/` | カテゴリ・タグの一覧 |
| `archives/<年>/`・`archives/<年>/<月>/` | 月別アーカイブのウィジェットのリンク先 |
| `search/index.html` | 検索（Pagefind） |
| `rss.xml` | RSS |
| `_astro/` | CSS・JS・フォント |
| `media/` | ダウンロードした画像 |
| `pagefind/` | 検索の索引 |
| `build-info.json` | ビルドしたときの公開記事と版の一覧（同期の確認に使う） |
| `404.html` | 不明な URL |
| `.htaccess` | UTF-8、ディレクトリ一覧の無効化、404、本公開前の `X-Robots-Tag` |

`https://test-cyujo.com/emdash-test/` のようにサブディレクトリで公開するときは、配置先 `XSERVER_DEPLOY_PATH` をそのディレクトリ（例: `/home/<サーバーID>/test-cyujo.com/public_html/emdash-test`）にし、次を設定します。

```bash
SITE_BASE=/emdash-test
SITE_URL=https://test-cyujo.com/emdash-test
```

リンク、CSS、画像は `/emdash-test/...` になります。`.htaccess` の `ErrorDocument` はドメインのドキュメントルートからのパス `/emdash-test/404.html` です。canonical、OGP、RSS の URL は `SITE_URL` のオリジンに `SITE_BASE` を付けた形です。

## コマンド

| コマンド | 用途 |
| --- | --- |
| `npm run dev` | CMS の開発サーバー |
| `npm run build` | Workers 向けの Astro ビルド |
| `npm run deploy` | Workers へデプロイ |
| `npm run deploy:contact` | メールフォームの Worker へデプロイ |
| `npm run deploy:sync-trigger` | 同期の確認を 30 分ごとに起動する Worker へデプロイ |
| `npm run build:xserver` | Xserver 向けの静的 HTML（本番の D1 を読む） |
| `npm run check:sync` | 公開中のサイトが EmDash の公開状態と一致しているか確かめる（`SITE_URL`・`EMDASH_URL`・`EMDASH_TOKEN`・`EMDASH_HEADERS` が必要） |
| `npm test` | 後処理、メールフォームの Worker、GitHub 起動リクエストのテスト |

## うまくいかないとき

- **ビルドが `Establishing remote connection` の後で失敗する** ときは、`CLOUDFLARE_API_TOKEN` の権限（D1・Workers R2 Storage・Workers Scripts の Edit）と `CLOUDFLARE_ACCOUNT_ID` を確認します。
- **画像のダウンロードで 401・403** になるときは、上の「Cloudflare Access で 403 になるとき」を見ます。CI では画像が1枚でも取れないと rsync の前に失敗します。
- **SSH は通るが rsync で失敗する** ときは、サーバーに `rsync` があるか、`XSERVER_DEPLOY_PATH` が実在するディレクトリかを確認します。
- **鍵が拒否される** ときは、登録したのが `.pub` ではなく、Secret に入れたのが秘密鍵かを確認します。パスフレーズ付きの鍵は Actions では使えません。
- **テンプレートに新しいページを足したら Xserver で 404** になるときは、動的ルートなら `getStaticPaths()` を足したか、ルートから書いたリンクがサーバー側の処理（API や `?query`）に頼っていないかを確認します。
- **公開したのに Xserver が古いまま** なときは、プラグインのログ（トークン未設定で skip していないか）と、Actions の実行履歴を見ます。スケジュールは日本時間の 3:00 と 15:00 です。
