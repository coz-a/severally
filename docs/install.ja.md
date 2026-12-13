# severally のインストールの詳細

<p><a href="install.md">English</a> | 日本語</p>

[README](../README.ja.md#インストール) のインストールの節に入れていない詳細です。ふつうに入れるだけなら、README の 1 行で
足ります。

npx はパッケージを自分のキャッシュに取ってきて、そこからインストーラを動かします。インストーラが入れるサーバと Skill は
そのキャッシュを参照しないので、あとでキャッシュを消しても構いません。

## 必要なもの

severally を入れる前に、相談したい CLI を少なくとも 1 つ入れてログインしてください。4 つすべてを入れる必要はありません。
導入と認証の方法は、各 CLI の公式ガイドにあります。

| CLI | 導入とログイン |
|---|---|
| Codex | [導入](https://developers.openai.com/codex/cli)・[ログイン](https://learn.chatgpt.com/docs/auth) |
| Claude Code | [導入と認証](https://code.claude.com/docs/en/setup) |
| Antigravity | [導入](https://antigravity.google/docs/getting-started?tab=cli)・[認証](https://antigravity.google/docs/install?tab=cli) |
| OpenCode | [導入](https://dev.opencode.ai/v2/docs)・[プロバイダーへの接続](https://dev.opencode.ai/v2/docs/providers) |

導入後は新しいターミナルを開き、CLI を `PATH` から使えるようにしてください。severally は CLI の既存のログインを使います。
インストーラが準備するのはサーバとクライアントへの登録で、相談相手のアカウントは設定しません。

`~/.codex/packages` 配下に入る Codex の standalone 版は、そのまま使えます。このとき実行ファイルは認証情報
ディレクトリの中にあるため、severally はディレクトリ全体ではなく、そこに既にある項目を 1 つずつ拒否します。相談中に
そこへ新しく作られたファイルは読めます。`status` はモデルを呼ばずにこの配置を表示します。ディレクトリ全体を
拒否させるには、Codex を `~/.codex` や移設した `CODEX_HOME` の外に導入するか、`clis.codex.bin` に外部の
インストールを指定してください。ディレクトリの中を指すシンボリックリンクでは配置を変えたことになりません。認証情報は
元の場所に残せます。どちらの配置でも、個別ファイルの rename 置換や任意パスの読取り制限は解消しません。[残る制限](how-it-works.ja.md#相談相手を読み取りだけにとどめる仕組み)を参照してください。

OpenCode 2.x の認証回復には、Node の任意機能である `node:sqlite` も必要です。severally は実行時に利用できるかを
確かめます。古い Node 22 の一部ではフラグなしで使えません。`severally-mcp status` はログイン状態とは別に、この
機能の状態を表示します。利用できない場合は、Node.js を現在サポートされているバージョンへ更新してください。通常の CLI
ログインと、認証回復を必要としない相談は引き続き受け付けます。OpenCode のセッション DB がある状態でモデルのエラーが
起きた場合にも、元のエラーに認証回復を使えない理由を添えます。これは元のエラーの原因を断定するものではありません。
Node の最低要件は 22 のままです。

README に書いた Node.js 22 以降とログイン済みの CLI のほかに、次の条件があります。

- macOS / Linux ではnpm のグローバルのフォルダについて必要なことはありません。既定のプラグイン方式（下記）は
  `npm install -g` で、Codex のプラグインが起動する `severally-mcp` コマンドを `PATH` に置きます。npm がグローバルに
  入れられないとき（たとえば sudo が要る、npm のグローバルのフォルダが `PATH` に無い）は、インストーラが代わりに
  Codex を直接登録します。ほかに必要なことはありません。`--manual` を付ければ、このコマンドは要りません。
- Windows ではPowerShell かコマンドプロンプトからネイティブに動きます。WSL は要りません。CLI は `PATH` と
  `PATHEXT` から探します（`.exe`、`.cmd`、`.bat`、空白を含むパスにも対応します）。

インストーラとサーバは、CI で Linux・macOS・Windows のテストをしています。マーケットプレイスからの導入を
試したのは Linux です。Windows では Windows 10 以降、PowerShell 5.1、および .NET の `Add-Type` と
ネイティブ API を許可する環境が必要です。管理された起動・停止の実機試験と残る制限は
[停止の仕組み](how-it-works.ja.md#記録)を参照してください。

## CLI 更新後の互換性確認

通常の `npm test` はオフラインの fixture で確認します。次のコマンドは明示的に実際の相談を始め、選んだ CLI の
使用枠を消費します。認証済みの CLI がある環境で、ソースのチェックアウトから実行してください。

```bash
node scripts/doctor.mjs --target codex
node scripts/live-check.mjs --target codex --mode review
node scripts/live-check.mjs --target codex --mode sandbox
node scripts/live-check.mjs --target codex --mode followup
node scripts/live-check.mjs --target codex --mode cancel
```

`codex` は、設定した相談相手の名前、CLI、モデルのいずれかに置き換えられます。`doctor` は合成した検査用ファイルで、
通常ファイルの読取りと禁止操作を確かめます。`followup` は最初の相談が成功したあとに追加質問を始めます。`cancel` は
500 ミリ秒後に取消しを求めます。すでに相談が終わっていれば、取消しの結果は判定不能です。ジョブを取り消せたことだけ
では、子孫プロセスの終了は確認できません。Windows で親が先に終了した場合は、特に別の確認が必要です。

doctor の各行には `evidence`、live-check の出力には `compatibility:` に続く JSON の記録が付きます。共通形式には
形式のバージョン、日時、severally と CLI のバージョン、OS と Node のバージョン、設定したモデルと effort、起動時に指定したモデル、相談・
読取り・禁止操作・追加質問・取消しの結果を残します。試していない検査は `not_run`、観測できない実モデルと実効 effort
は `null` です。現在のジョブ記録だけではプロバイダーが実際に使ったモデルと effort を独立に確認できないため、これらの
スクリプトでは観測値を null のまま残します。起動の成功や設定値を、実効値の証拠にはしません。ツール名やイベント形式の
変更を調べる場合は、個別の検査結果と該当する CLI イベントも記録と一緒に保存してください。

## コマンドライン

```bash
npx -y severally-mcp@latest install [--dry-run] [--manual] [--force] [--skip-global] [--allow-local-tools] [--allow-start]
```

npm がインストーラの代わりに導入済みのサーバを選ぶときは、パッケージとインストーラの実行ファイルを別々に指定します。

```bash
npx --yes --package=severally-mcp@latest -- severally-install --dry-run
```

変更内容を確認したら、`--dry-run` を外してインストールします。ソースのルートからも使えます。
`severally-mcp` という名前の導入済みランタイムには、`severally-install` の実行ファイルは含まれません。

| オプション | すること |
|---|---|
| `--dry-run` | 何を変えるかを表示するだけで、何も変えない |
| `--manual` | プラグインを入れる代わりに、MCP サーバを登録して Skill を写す（Windows の既定） |
| `--force` | すでに登録してあっても、そのままにせず登録し直す |
| `--skip-global` | プラグイン方式で npm のグローバルなインストールを飛ばす。`PATH` 上の `severally-mcp` がすでにこのインストールを指しているときだけ使える |
| `--allow-local-tools` | severally の手元で完結する 5 つのツールを、確認なしで Claude Code の許可リストに足す。`consult_start` は確認を残す |
| `--allow-start` | `consult_start` を、確認なしで Claude Code の許可リストに足す。相談が承認なしで始まる。[後述](#相談の開始の確認も省く)を参照 |


## クローンから入れる

macOS / Linux では次のコマンドを実行します。

```bash
git clone https://github.com/coz-a/severally.git
cd severally
npm install                 # 依存パッケージを取得する
node scripts/install.mjs    # --dry-run を付けると、何も変えずに変更内容だけを表示する
```

Windows ではPowerShell で次のコマンドを実行します。

```powershell
git clone https://github.com/coz-a/severally.git
cd severally
npm.cmd install
node scripts/install.mjs
```

インストールのあとはクローンしたフォルダを移しても消しても構いません。Node.js は残しておく必要があります。
`npm run init-config`（README の[設定](../README.ja.md#設定)を参照）を使うなら、フォルダは残してください。

## 登録の確かめ方

`npx -y severally-mcp@latest status` を実行すると、相談を始めずに、まとめて確かめられます。設定ファイルが正しいか、
この機械から使える相談相手（使えないものはその理由）、入っている写しのバージョンがそろっているか、どのクライアントに
severally が登録されているか、各 CLI にログインしているかを表示します。ログインの確認は各 CLI 自身の状態確認
コマンドを読むだけで、プロンプトは送りません。Claude Code は `claude auth status`、Codex は `codex login status` です。
OpenCode は `opencode auth list` で保存されている認証情報の数を見ます（環境変数のキーでも動くので、保存が無くても
警告にとどめます）。ログインの確認には相談用の `clis.<cli>.bin` と `env` を使います。
Codex や Claude の認証先を移設した設定も反映します。OpenCode は相談と同じく、
`SEVERALLY_OPENCODE_CRED_HOME` が指定する認証元を確認します。クライアント登録はホストの `PATH` 上のコマンドで
別に確認するため、相談先の実行ファイルを変更しても登録の確認先は変わりません。

独立した確認は並行して実行します。各コマンドの待機上限は5秒、全確認の共通予算は20秒で、プロセス停止には
設定済みの猶予時間が加わります。時間切れやログイン確認コマンドの未対応は「could not tell」と表示し、
直接確認する方法や更新を案内します。未ログインとは表示しません。無効にした CLI は実行せず、
アカウント情報や認証情報も表示しません。ログイン確認コマンドのない Antigravity は「not checked」と表示します。
status では使用枠の残量や実相談の成功は確かめません。

クライアントごとに自分で確かめるときは、再起動したあとに次を実行します。持っていない CLI の行は飛ばしてください。

```bash
# macOS / Linux（プラグイン方式）
claude plugin details severally      # Skills (1) / MCP servers (1)
codex  plugin list                   # severally@severally-local  installed, enabled
# Windows、または --manual（手動方式）
claude mcp get severally
codex  mcp get severally
# 両方の方式で共通
agy      mcp list                    # severally  stdio  enabled
opencode mcp list                    # severally  connected
```

Codex と Claude Code がある機械での出力の一部を示します。

```text
config: ok

consultants:
  codex: codex, gpt-6.3-astra  available
  claude-code: claude-code, claude-fable-5-2  available

clients:
  Claude Code  registered (listed by the client)
  Codex        registered (listed by the client)

login (out of quota is not checked; the first consultation shows it):
  codex        logged in
  claude-code  logged in
```

## Claude Code のプラグインマーケットプレイスから入れる

Claude Code だけで使うなら、クローンもインストーラも要りません。Claude Code で次を実行します。

```text
/plugin marketplace add coz-a/severally
/plugin install severally@severally
```

Claude Code を再起動し、`claude plugin details severally` で確かめます。プラグインはサーバを `node` で起動するので、
Node.js 22 以降が `PATH` に入っている必要があります。ツールは `mcp__plugin_severally_severally__*` の名前で
現れます。この方法を実機で確かめたのは Linux だけです。

Codex、Antigravity、OpenCode からも使うなら、クローンしてインストーラも実行します（[クローンから入れる](#クローンから入れる)を参照）。
インストーラはマーケットプレイス版を見つけると、Claude Code はそちらに任せます。マーケットプレイス版より先に
インストーラを実行していた場合は、もう一度実行してください。そのままだと Claude Code が severally を二重に読み込みます。
インストーラは自分が以前に入れた Claude Code 用の写しと登録を、バックアップしてから取り除きます。マーケットプレイス版が
入ったあとは、同じインストーラの実行でそれも更新されます（[更新](#更新)を参照）。

## 2 つのインストール方式

インストーラはseverally を 2 つの方式のどちらかで登録します。macOS / Linux の既定はプラグイン方式、Windows の
既定は手動方式です。macOS / Linux でも手動方式にするには `--manual` を付けます。

| | プラグイン方式（macOS / Linux の既定） | 手動方式（`--manual`、Windows の既定） |
|---|---|---|
| Claude Code | プラグインを `~/.claude/skills/severally/` に置く（`severally@skills-dir`） | `claude mcp add --scope user` と、Skill の単独のコピー |
| Codex | `~/.severally/marketplace/` に写したマーケットプレイスから `codex plugin add` | `codex mcp add` と、Skill の単独のコピー |
| Antigravity | `agy mcp add` と、Skill の単独のコピー（プラグインの経路が無いので、どちらの方式でも同じ） | 同じ |
| OpenCode | `opencode mcp add severally -- …` と、Skill の単独のコピー（プラグインの仕組みが無いので、どちらの方式でも同じ） | 同じ |
| MCP ツール名 | `mcp__plugin_severally_severally__*` | `mcp__severally__*` |

## インストーラが変えるもの

- サーバを依存パッケージごと `~/.severally/runtime/severally-mcp.mjs` に写します。どの登録もクローンした
  フォルダではなく、この写しを指します。
- macOS / Linux のプラグイン方式では、runtime を `severally-runtime` というパッケージ名で npm のグローバルにも入れます。
  これで、Codex のプラグインが起動する `severally-mcp` コマンドが入ります。以前のインストールが残した `severally-mcp`
  という名前のグローバルなパッケージは、先に `npm uninstall -g severally-mcp` で取り除きます。npm がコマンドを
  グローバルに入れられないとき、または `PATH` の先頭にないときも、インストーラは止まらず、代わりに Codex を直接
  登録して、そう表示します。登録は `--manual` と同じ `codex mcp add` で、長い `consult_get` の待ちも同じです。
  `--skip-global` を付けるとグローバルなインストールを飛ばしますが、`PATH` 上の `severally-mcp` がすでに写した
  runtime を指している場合しか受け付けません。手動方式ではグローバルなインストールは要りません。
- クライアントの設定は各 CLI のコマンド（`plugin add` / `mcp add`）だけで変えます。例外は手動で登録する Codex で、
  `config.toml` の `[mcp_servers.severally]` の表に `tool_timeout_sec = 660` の 1 行も書きます（Codex のプラグインと
  同じ長い待ちにするためで、`codex mcp add` では設定できません）。表にすでに `tool_timeout_sec` があれば、その値を
  残し、待ち時間もそれに合わせます。1 行を書けなければ、長い待ちなしで Codex を登録し、そう表示します。
- 何かをする前に、各クライアントの設定ファイル（`~/.claude.json`、`~/.codex/config.toml`、`~/.gemini/config/mcp_config.json` と
  `~/.gemini/antigravity-cli/settings.json`、`~/.config/opencode/opencode.json(c)`）と既存の Skill のディレクトリを、
  `~/.severally/backups/<timestamp>/` にバックアップします。バックアップの名前は元のパスから付けます。
- 方式を切り替えると、もう一方の方式で残った重複の登録を、バックアップしてから取り除きます。
- Claude Code にマーケットプレイス版の severally がすでに入っていれば、Claude Code には登録しません。以前に
  インストーラが入れた Claude Code 用の写し（`~/.claude/skills/severally`）とユーザスコープの登録も取り除きます。
  マーケットプレイス版の更新も行います（[更新](#更新)を参照）。
- 最後に、Claude Code があり、`~/.claude/settings.json` が severally の手元で完結する 5 つのツールをまだ許可して
  いなければ、足すかどうかを訊きます。続けて `consult_start` について別に訊きます（次の節を参照）。このファイルの
  ほかの部分は変えません。
- Codex のマーケットプレイスのファイル `.agents/plugins/marketplace.json` は、このリポジトリから写します。
  公開されているマーケットプレイスは使いません。

## 外に何も送らないツールの許可の確認を省く

`consult_start` 以外の 5 つのツールは手元で完結します。`consult_get`（相談が動いている間、繰り返し呼ぶ）、`consult_list`、
`consult_cancel`、`consult_record`、`consult_export` です。`consult_start` は確認を残します。ほかのベンダーに材料を
送るのはこの呼び出しなので、インストーラはあなたが求めたときだけ足します（[後述](#相談の開始の確認も省く)）。

- **Claude Code**: Skill が、呼ばれたターンの間はこの 5 つを許可します（`allowed-tools`）。そのため相談のポーリングで
  毎回は確認が出ません。代わりに Skill 自体の承認を 1 度求められます。後のターン（判定の記録や追加質問）でも省くために、
  インストーラが足すかどうかを訊きます。インストールの最後に、Claude Code があり、`~/.claude/settings.json` が
  この 5 つをまだ許可していなければ、端末で「Let Claude Code run ... without asking each time? [Y/n]」と訊きます
  （既定は Y）。`--allow-local-tools` を付けると、訊かずに足します（スクリプトからのインストール向け）。端末が無く、
  フラグも無いときは何も変えず、フラグを付けてやり直す方法を表示します。先に `settings.json` をバックアップし、
  ほかの設定は残し、同じ規則を二重には追加しません。規則の接頭辞は、プラグイン方式とマーケットプレイス版では
  `mcp__plugin_severally_severally__`、手動方式では `mcp__severally__` です。手で足すときは、
  `~/.claude/settings.json` に次を書きます（`--manual` では `mcp__plugin_severally_severally__` を
  `mcp__severally__` に読み替えます）。
  ```json
  { "permissions": { "allow": [
    "mcp__plugin_severally_severally__consult_get", "mcp__plugin_severally_severally__consult_list",
    "mcp__plugin_severally_severally__consult_cancel", "mcp__plugin_severally_severally__consult_record",
    "mcp__plugin_severally_severally__consult_export"
  ] } }
  ```
- **Codex**: `codex mcp add` で登録したサーバ（`--manual`）なら、`~/.codex/config.toml` にツールごとの表を書きます。
  [公式の設定一覧](https://developers.openai.com/codex/config-reference)には `auto`・`prompt`・`writes`・`approve` があります。
  Linux / Codex 0.164.0 の非対話試験では、`approval_policy = "never"` のままでは `consult_start` が拒否され、
  ツールごとの `approve` 設定後は開始・取得・記録がローカルの合成テストサーバへ届きました。
  プラグインが提供するサーバの場合は未検証です。許可したいツールだけを指定してください。インストーラはこの設定を追加しません。
  ```toml
  [mcp_servers.severally.tools.consult_get]
  approval_mode = "approve"
  ```
- **OpenCode** は自分の `permission` の設定で変えていなければ、MCP ツールを確認なしで使います。
- **Antigravity**: MCP ツールを 1 つずつ許可する規則の書き方を確かめていないので、ここでは扱いません。

インストーラはCodex・Antigravity・OpenCode の許可には触りません。

### 相談の開始の確認も省く

エージェントは自分から相談します（相談するかどうかを訊かないよう Skill が指示しています）。そのため `consult_start` の
確認を残すと、エージェントが始める相談のたびに 1 回あなたの確認を待ちます。この確認は、材料が手元を離れる前の
唯一の歯止めなので、既定では残します。Claude Code で省く方法は 3 つあります。

- 確認の画面で「Yes, and don't ask again」を選ぶ。Claude Code はその規則をプロジェクトの
  `.claude/settings.local.json` に保存するので、そのプロジェクトにだけ効きます（Claude Code 2.1.339 で確認）。
- インストーラの「Also let it start consultations (consult_start) without asking each time?」に yes と答える
  （既定は no）か、`--allow-start` を付けてインストールする。規則は `~/.claude/settings.json` に入り、どこでも効きます。
- 許可リストに `mcp__plugin_severally_severally__consult_start`（`--manual` では `mcp__severally__consult_start`）を
  自分で足す。

Codex では上のツールと同じ書き方で `config.toml` に `[mcp_servers.severally.tools.consult_start]` の表を書きます
（`--manual` で登録した場合。プラグイン方式では確かめていません）。

そうすると、どの相談でも次のものが、あなたに訊かずに各相談相手のモデルへ送られます。ブリーフ、渡したファイル、
相談相手が実行中に読んだものです（[相談相手が読めるものとできること](../README.ja.md#相談相手が読めるものとできること)）。
エージェントが触れるものがすべてそのベンダーに渡ってよい環境でだけ、省いてください。

## 更新

更新後はクライアントを再起動し、新しいサーバを使ってください。

`npx -y severally-mcp@latest install` の `@latest` を付けると、npx は毎回 npm に最新版を問い合わせ、
キャッシュにある古いバージョンは使いません。バージョンごとの変更点は[リリース](https://github.com/coz-a/severally/releases)にあります。

開発中のクローンでは`npm run build` のあとに `node scripts/install.mjs` を再実行すると、
生成したサーバとSkillを各クライアントのインストール先に反映できます。既存の直接登録を置き換える必要がある場合は `--force` を付けます。実行後はクライアントを再起動してください。


`npx -y severally-mcp@latest install` を実行します。
クローンから入れた場合は、pull してから `npm install` と `node scripts/install.mjs` をもう一度実行します。
インストーラは新しいサーバの構文を確かめ、前の runtime とマーケットプレイスのファイルを `~/.severally/backups/` に
バックアップしてから置き換えます。そのあとクライアントを再起動します。

クローンしたフォルダそのものを登録していた古いバージョンで入れた場合は、一度だけ `--force` を付けてください。既存の登録が
写した runtime を指すように切り替わります。付けなければ、既存の登録はそのまま残ります。

マーケットプレイスから入れた場合は、Claude Code にマーケットプレイス版の severally がすでに入っていれば、インストーラが
`claude plugin marketplace update severally` と `claude plugin update severally@<マーケットプレイス名>` も実行します。
そのため `npx -y severally-mcp@latest install` を 1 回実行すれば、すべての写しが同じバージョンになります。失敗したときは、
Claude Code の中で実行するコマンド `/plugin marketplace update severally` を表示します。そのあと Claude Code を
再起動してください。Claude Code だけなら、インストーラの代わりにこのコマンドを自分で実行しても構いません。
自動の更新は既定では無効です。有効にするには、`/plugin` の Marketplaces で severally を選び、Enable auto-update を
選びます。Codex、Antigravity、OpenCode は `~/.severally/runtime` にある別の写しを使い、どちらの写しも同じ
`~/.severally/config.json` を読みます。インストーラが両方を同じバージョンにそろえます。設定の書き方が変わる
リリースでは、これが大事になります。`~/.severally/runtime` か `~/.claude/skills/severally` の
写しが答えているサーバと違うバージョンなら、`consult_start` の応答の `stale_install` がそれを知らせます。中身は
それぞれの写しのバージョンと、そろえるためのコマンドです。

## アンインストール

マーケットプレイスから入れた場合（Claude Code）は、Claude Code で次を実行します。

```text
/plugin marketplace remove severally    # プラグインもアンインストールされる
```

Windows（既定の手動方式で入れた場合）は、次のコマンドで取り除きます。

```powershell
claude mcp remove severally -s user
codex mcp remove severally
agy mcp remove severally
# opencode には `mcp remove` が無いので、$HOME/.config/opencode/opencode.json の
# "mcp" オブジェクトから "severally" の項目を消す
Remove-Item -LiteralPath "$HOME/.claude/skills/severally" -Recurse -Force
Remove-Item -LiteralPath "$HOME/.codex/skills/severally" -Recurse -Force
Remove-Item -LiteralPath "$HOME/.gemini/config/skills/severally" -Recurse -Force
Remove-Item -LiteralPath "$HOME/.config/opencode/skills/severally" -Recurse -Force
Remove-Item -LiteralPath "$HOME/.severally/runtime" -Recurse -Force
# 以前にグローバルなコマンドを入れていた場合だけ（古い名前は以前のインストール用）:
npm.cmd uninstall -g severally-runtime
npm.cmd uninstall -g severally-mcp
```

`CODEX_HOME` を設定している場合は、Codex の Skill について `$HOME/.codex` の代わりにそのディレクトリを使います。

macOS / Linux で、プラグイン方式で入れた場合は次のとおりです。

```bash
rm -rf ~/.claude/skills/severally                       # Claude Code
codex plugin remove severally --marketplace severally-local
codex plugin marketplace remove severally-local
agy   mcp remove severally                              # Antigravity（どちらの方式でも直接登録している）
rm -rf ~/.gemini/config/skills/severally
# OpenCode（どちらの方式でも直接登録している。opencode には `mcp remove` が無いので、
# "mcp" オブジェクトから "severally" の項目を手で消す）:
#   ~/.config/opencode/opencode.json(c) を編集する
rm -rf ~/.config/opencode/skills/severally
npm uninstall -g severally-runtime
npm uninstall -g severally-mcp    # 以前のインストールが残していた場合だけ
rm -rf ~/.severally/runtime ~/.severally/marketplace
```

macOS / Linux で、手動方式で入れた場合は次のとおりです。

```bash
claude mcp remove severally -s user
codex  mcp remove severally
agy    mcp remove severally
# opencode: ~/.config/opencode/opencode.json(c) の "mcp" オブジェクトから
# "severally" の項目を手で消す
rm -rf ~/.claude/skills/severally ~/.codex/skills/severally ~/.gemini/config/skills/severally \
       ~/.config/opencode/skills/severally
# 以前にグローバルなコマンドを入れていた場合だけ（古い名前は以前のインストール用）:
npm uninstall -g severally-runtime
npm uninstall -g severally-mcp
rm -rf ~/.severally/runtime ~/.severally/marketplace
```

どちらの方式でも、履歴とバックアップは `~/.severally/` に残ります（要らなければ消してください）。
