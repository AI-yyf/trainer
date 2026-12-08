# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — AIを鍛える · AIとともに成長する · AIと人がともに育つ場所" width="100%" />

**VS Code のサイドバーとブラウザのサイドパネルに住み着く、長期のコーディング＆学習コーチ。**

**チャットで自由に教え、プロジェクトリポジトリを厳格に読み取り専用に保ち、7 言語の実コードで検証して「独力での習得」だけを認定します。**

**// 実装通過 ≠ 独力習得 // 検証 + 復習 = 成長**

[English](README.md) · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · 日本語 · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#インストール)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#品質ゲート)
[![Providers](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#セットアップは3ステップで完了)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--8言語)

[なぜ](#なぜ-trainer-を作ったのか) ·
[インストール](#インストール) ·
[3ステップ](#セットアップは3ステップで完了) ·
[仕組み](#コアの仕組み) ·
[2つの入口](#2つの入口--1つの対話) ·
[Remote-SSH](#remote-ssh-companion) ·
[比較](#比較) ·
[5分デモ](#5分デモ) ·
[設計](#なぜ使い心地が違うのか) ·
[アーキテクチャ](#アーキテクチャ) ·
[安全モデル](#安全モデル) ·
[品質](#品質ゲート) ·
[謝辞](#謝辞) ·
[🎭 キャスト](docs/CAST.md)

</div>

---

## なぜ Trainer を作ったのか

> 開発者がつまずくのは、チュートリアルが足りないからではありません。
> 学習ループを閉じてくれるものが何ひとつないからです。

LLM との会話は閉じた瞬間に蒸発し、動画は一方通行。火曜日に半分だけ分かったつもりの概念は、金曜日には消えています。

さらに厄介なのが **バイブコーディング** — 何ヶ月も AI にコードを書かせ続け、自分は何も理解していない状態です。

**Trainer はこの問題をエディタの中から解決します。**

これはただのチャットラッパーではなく、記憶とカリキュラムと試験方針を備えたコーチです：

- 学習を段階ごとに**計画**し、感覚ではなく「本当に到達している位置」を追跡します
- 実際のプロジェクトに根ざしたカード、理論ドリル、インライン演習であなたを**鍛えます**
- 実際のコードで習得を**検証**します — 現在のファイルが証明しない限り、FastAPI について語っても習得とは認めません
- セッション・プロジェクト・週をまたいであなたを**記憶**し、**FSRS** の忘却曲線に沿って復習をスケジューリングします
- リポジトリを代わりに書き換えることは**決してありません** — チャットでは原理も完全なコードも自由に教えつつ、`<ProjectRoot>` は厳格に読み取り専用に保ち、支援ありの通過と独力習得を明確に区別します

**そして、この規律はコードの外へも広がります。** 同じ「まず検証」のループは、精読・原理講義・人文／語学学習も専用の検証パックと成長軸で支えます。

<div align="center">

| バイブコーディング · 今日の常識 | Trainer · あるべき姿 |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# 本当に理解しましたか？` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| 出力 = 忘却 | 出力 + 記憶 + 想起 = 成長 |

</div>

---

## インストール

**ビルド済み VSIX から（CI 検証済み 3 プラットフォーム）：**

お使いの OS とアーキテクチャ（`darwin-arm64` / `linux-x64` / `win32-x64`）向けの `.vsix` を [Releases](https://github.com/AI-yyf/trainer/releases/latest) からダウンロードします：

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

または VS Code の拡張機能パネル → `···` → *VSIX からのインストール…* → ウィンドウを再読み込み。詳細は [`extension/README.install.md`](extension/README.install.md) を参照してください。

**ブラウザ拡張機能 & Side Panel（1 回読み込みで以後は自動更新）：**

1. VS Code で **設定 → ブラウザ拡張と Side Panel** を開き、**自動更新フォルダーを準備（推奨：1 回読み込みで自動更新）** をクリック — Trainer が `~/.trainer/browser-capture`（ワンタイム認証＋SHA-256 `contentHash` 付き）を同期してフォルダーを開き、**自動的に `chrome://extensions`（または `edge://extensions`）を起動します**
2. 右上の **デベロッパー モード** をオンにし、**パッケージ化されていない拡張機能を読み込む** で `~/.trainer/browser-capture` を 1 回選択 — コード不要で自動接続し、今後の Trainer 更新時はバックグラウンドで自動同期・安全リロードされます（サイドパネル表示中は中断せずポップアップに **今すぐ再読み込み** を表示。デスクトップ `.zip` 方式も併設）

**ソースからビルド：**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

リポジトリを VS Code で開いて `F5`（Extension Development Host）を押すか、`npm run package:vsix` で VSIX を生成します。

**動作要件：** VS Code `≥ 1.96` · Python `3.12`（ソースビルド時のみ；VSIX には凍結済み sidecar を同梱）· macOS (`arm64`) / Linux (`x64`) / Windows (`x64`)。

---

## セットアップは3ステップで完了

コールドスタートに**設定の壁はありません**。Trainer を開けばすぐ**対話**に入れます。モデルを接続するときも 3 ステップだけです：

1. 右上の歯車アイコンから **設定 → 接続** を開く
2. **48 種のビルトインプロバイダテンプレート**（`OpenAI`、`Anthropic`、`Gemini`、`OpenCode Go`、`OpenRouter`、`DeepSeek`、`Ollama`、または中継 JSON 貼り付け自動入力）と明示的プロトコル（`OpenAI Chat`、`OpenAI Responses`、`Anthropic Messages`、`Gemini`、`Azure OpenAI`）を選び、**API キー**（VS Code `SecretStorage` 経由で OS キーチェーンにのみ保存）・**モデル** を入力
3. ローカルのプロキシ環境変数（`HTTP_PROXY` / `HTTPS_PROXY`）で `502` やタイムアウトが起きる場合は、**ネットワークプロキシ**を **システムプロキシを無視（直接接続）** に切り替えて **接続テスト**

Trainer がライブモデル一覧を取得し、ストリーミング・ツール呼び出し・推論能力を実測して、エラーも誤魔化さず通知します（`invalid_key_or_permission`、`network`、空ストリーム拒否）。

<p align="center">
  <img src="assets/screenshots/ja-JP/settings-connected.png" alt="設定の接続サマリー" width="380" />
  <img src="assets/screenshots/ja-JP/settings-quick-setup.png" alt="接続編集とプロキシ直接接続バイパス" width="380" />
</p>

---

## コアの仕組み

### ① 検証ゲート — あなたがコードを書き、コード自身が証明する

実際のファイルに対して検証が走るまで、トレーニングカードは絶対に前進しません。「完了としてマーク」ボタンは意図的に存在しません。

<p align="center"><img src="assets/feat-verify.png" alt="検証ゲート" width="720" /></p>

- **7 言語対応の読み取り専用 `CodeToolchainPlanner`**（`server/app/evaluator/verifiers.py`, `service.py`）：**Python・TypeScript・JavaScript・Go・Rust・C・C++** の実検証を実行し、すべてのコンパイラ／ビルドキャッシュを `<LibraryRoot>` 内へ強制配置して `<ProjectRoot>` をバイト単位で無汚染に保ちながら、`acceptance_criteria` と `expected_symbols` を項目別に採点
- **多教科 fail-closed 決定論的検証フック**（`server/app/evaluator/verifiers.py`, `hooks.py`）：`combine_verdict()` は決定論的フックに `SKIPPED` や `PENDING` が 1 つでも含まれる場合（明示的な人手採択がない限り）`PENDING` を維持し、不完全な検証を通過させません。コード以外にも数式導出（`FormulaStructureHook`）、論文・精読の引用参照（`CitationReferenceHook`）、文字数・語数範囲、禁止表現、段落構成、括弧・引用符の対応を検証
- **単調増加アシスト記録**（`server/app/training/attempt_store.py`）：進行中の試行を再利用する際に `assistance_level` を単調マージ（`independent` → `hint` → `guided` → `demonstrated`）し、ヒントや手本付きの通過が静かに「独力習得」へ戻るのを防止
- **VS Code Testing API 証明**（`extension/src/testing/`）：実際のテスト成否を `/training/verification/attest` へ報告 — 中断や不明結果を合格と偽装しません
- **Remote-SSH 読み取り／検証プロキシ**：API キーやライブラリを外に出さずリモートホスト上で検証を実行

### ② プロジェクト横断アイデンティティ・長期記憶 & 単一統合 `<LibraryRoot>`

Trainer が覚えた学習者像・記憶・収集資料・講義ノートはすべて**1 つの `<LibraryRoot>` ディレクトリ**に統合され、あなたの開発リポジトリを 100% クリーンに保ちます（`git status` 汚染ゼロ）。

<p align="center"><img src="assets/feat-memory.png" alt="長期記憶と単一ルート LibraryRoot" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + 読み取り専用 (0o444) USER.md / MEMORY.md / TEACHING.md 投影
├── Trainer Library/          # 直接開ける資料群 & 自動保存 Markdown 講義ノート
│   ├── 講義ノート/            # `library_write(action="save_lecture_note")` で出力
│   └── Papers/               # 取り込んだ PDF、Web 抜粋、リファレンスノート
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`)、Qdrant ベクトル索引、チェックポイント、監査ログ
```

- **人中心のクロスプロジェクト `IdentityService`（`SOUL.md` SSOT）**（`server/app/core/identity.py`）：`<LibraryRoot>/Identity/SOUL.md` を単一情報源として管理し、自動生成される読み取り専用（`0o444`）プロファイル（`USER.md`, `MEMORY.md`, `TEACHING.md`）を同期。プロジェクトや教科をまたいで同一人物を理解しつつ、各教科の習熟は独自の検証証拠でのみ認定
- **`PersonalMemoryService`（FTS5 + `EventLedger` + 非ブロッキング抽出）**（`server/app/memory/personal_memory.py`）：学習の好み・思考習慣・修正指示を SQLite FTS5 に索引化し `EventLedger` で監査記録。ターン後の非ブロッキングフックで静かに記憶を抽出し、チャットには控えめな **記憶を更新しました** ピルのみを表示（ワンクリックで確認・取消、本文への定型文追加なし）
- **間隔反復 & 実装集中の保護**：構造化 SQLite + セマンティック検索（`Qdrant` + ローカルフォールバック）を **`py-fsrs`** の忘却曲線でスケジューリング（`server/app/memory/review_scheduler.py`）。進行中の実装スレッド中は復習通知を抑止し、プロジェクト横断の転移スキルには複数ワークスペースの証拠を要求（`server/app/memory/transfer_skills.py`）

### ③ RethinkFun State-Flow トレーニングループ

Trainer の状態フロー型直観指導メソッドは、AI 技術系クリエイター **[RethinkFun](https://rethink.fun)** 氏の解説手法から直接インスピレーションを得ています（既存手法の詰まり所から入り、「明らか」「自明」といった省略を排して状態変化を一歩ずつ導出し、最小限の実装コードと原理を常に往復させる方針）。別画面のカード管理 CRUD に飛ばされることなく、トレーニングはそのまま対話の流れに溶け込みます：

<p align="center"><img src="assets/feat-training.png" alt="トレーニングループ" width="720" /></p>

- **3 つの明確な指導レーン**（`server/app/pedagogy/` + `server/app/llm/`）：
  - **高速コードガイド**：実シンボルと失敗チェックを起点に、余計な説教なしで次の一手を案内
  - **状態フロー深掘り講義（`save_lecture_note`）**：「明らかに」等の水増し語を排し、状態変化ごとに数式と最小コードを結び付け、`<LibraryRoot>/Trainer Library/` に整理済み `.md` を自動保存
  - **事実に基づく進捗照会（`inspect_learning_truth`）**：サーバー記録を直接参照し、内部 UUID や生 JSON を漏らさず回答（証拠 0 件なら正直に 0 と伝えます）
- **5 フェーズ状態遷移マシン**（`LEARN → TRY → VERIFY → REFLECT → RETURN`、`server/app/training/handoff.py`）

### ④ 統一エージェントループ・ライブ思考ブロック & 読み取り専用 `<ProjectRoot>`

コーチはファイル・診断結果・ワークスペース構成を読み取りますが、本番コードを書くのは常にあなたです（`server/app/workspace/authority.py` がソース書き換えを遮断）。

<p align="center"><img src="assets/feat-youwrite.png" alt="あなたが書き、コーチが導く" width="720" /></p>

- **単一統一 `_execute_turn_events` ループ & Pi スタイルハーネス**（`server/app/llm/agent_loop.py`, `harness.py`）：8 つの直交ツールプリミティブ（`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`）を統一ストリーミングループで実行。`build_static_coaching_prefix` を先頭バイトに固定して KV キャッシュを維持し、65%/35% Head+Tail 出力切り詰めとバッチ途中での `steering` 割り込みに対応
- **ライブ折り畳み Thinking ブロック + 多段階ツールタイムライン**：`reasoning_delta` を落ち着いた折り畳み思考ブロックへリアルタイム描画（本文出力が始まると自動で折り畳まれ、永続化された `reasoning` パートが回答本文に漏れることはありません）し、ステップ状態やクリック可能なファイル／資料チップ付きのツールタイムラインを併設
- **カーネルサンドボックス隔離 `library_exec`**：`<LibraryRoot>` 内のコマンド実行は OS カーネルサンドボックス（macOS `sandbox-exec` / Linux `bwrap`）下で fail-closed に実行され、`<ProjectRoot>` は厳格に読み取り専用を維持

### ⑤ グラウンディング・圧縮の誠実性 & 実トークン計測

- **厳格な圧縮の誠実性**（`server/app/llm/harness.py` の `structured_compaction_summary`）：長期セッションの圧縮時に成功ツール（`### Done`）と失敗／割り込みスキップ（`### Failed / Skipped`）を厳密に分離し、`### Cognitive State / Misconceptions` を保持することで、露出済みのつまずきや失敗を完了済みに偽装しません
- **4 プロトコル実測 `ProviderUsage` コンテキストリング**：OpenAI Chat・OpenAI Responses・Anthropic Messages・Gemini の実測 `prompt_tokens` / `completion_tokens` / `cached_tokens` / `total_tokens` を入力欄のコンテキストリングとセッションスナップショットへ直接反映し、実際の占有率と KV キャッシュヒット数を表示
- **決定論的な応答継続・リカバリガード**（`coaching_recovery.py`, `coaching_replies.py`）：空ストリーム・破損ツール応答・言語ずれ・プロバイダ障害を的確に捕捉し、無意味なスピナーを排除

---

## 2つの入口 + 1つの対話

> 静かで安定したシェル：**対話** と **資料** の 2 つの主ナビゲーション、右上の **学習ドロワー／履歴／設定**、そして**常に画面下部の入力欄ただ 1 つ（Single-Composer Sovereignty）**。

| サーフェス | 役割 | 内容 |
|---|---|---|
| **対話** (`coach`) | メイン作業面 | State-Flow ストリーミング応答、ライブ折り畳み **Thinking** ブロック、多段階**ツールタイムライン**、控えめなインライン**記憶更新**ピル、実測 `ProviderUsage` **コンテキストリング**、モデルメニュー内 6 段階思考強度ピッカー、セッション履歴の**名前変更＆削除**、折り畳み可能な**インライン練習カード**（第 2 テキスト欄なし）、`$` スキルパレット |
| **資料** (`resources`) | ライブラリ & リーダー | 単一 `<LibraryRoot>` フォルダツリー、高速ローカル検索、画像・KaTeX・Shiki・Mermaid 対応 VS Code Markdown プレビュー、PDF/DOCX/URL 取り込み、復元可能なゴミ箱 |
| **学習ドロワー** (`plan` / `training` / `progress`) | 読み取り専用メモリ | 対話の上に重なるモーダルシート（入力中の下書きを保持）。**現在の目標**・**期限の練習**・**習得状況**（％表記なしの**統一 4 セグメント能力バー**）を 3 枚で提示 |
| **設定** (`settings`) | 設定コンソール | 5 プロトコル接続 + **直接プロキシバイパス** + **6 段階思考強度**（任意トークン予算対応）、コーチ設定 + `SOUL.md` アイデンティティ + 個人記憶 + `$` スキル、**ワークスペース `<LibraryRoot>`** + Remote Companion、8 言語・オプトイン計測 |

*（既存の 6 内部ルート `coach` / `plan` / `resources` / `training` / `progress` / `settings` はディープリンクや状態復元の互換性のため維持されています。）*

<p align="center">
  <img src="assets/screenshots/ja-JP/chat-first-run.png" alt="初回起動の対話空状態" width="255" />
  <img src="assets/screenshots/ja-JP/coach-teach.png" alt="State-Flow 講義とノート保存・折り畳み練習バー" width="255" />
  <img src="assets/screenshots/ja-JP/plan.png" alt="4セグメント能力バーを備えた学習ドロワー" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/ja-JP/training.png" alt="単一入力欄を共有する展開済みインライン練習カード" width="255" />
  <img src="assets/screenshots/ja-JP/resources.png" alt="LibraryRoot に統合された資料ライブラリ" width="255" />
  <img src="assets/screenshots/ja-JP/coach-narrow.png" alt="340px 狭いサイドバーでのレスポンシブ表示" width="215" />
</p>

### カスタム `$` スキル — 作成・共有・導入

入力欄で `$` をタイプするだけでビルトインと自作スキルを呼び出せます。**設定 → コーチ → スキル** で管理でき、完全な純粋 JSON（`eval()` ゼロ・標準トリガー保護）で安全に共有できます。

<p align="center">
  <img src="assets/screenshots/ja-JP/skill-deck.png" alt="入力欄の $ スキルパレット" width="380" />
  <img src="assets/screenshots/ja-JP/skill-manager.png" alt="設定画面のカスタムスキル管理" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="カスタムスキル" width="720" /></p>

---

## Remote-SSH Companion

リモート Linux/SSH 開発でも **「ローカルの頭脳 ＋ リモートの手足」** 構成でフル機能が動きます：

- **UI 拡張・Python sidecar・API キー・`<LibraryRoot>`** は常に**手元のローカルマシン**に留まります
- **`remote-extension/`**（`Trainer Workspace Companion`、`extension/bundled/remote/trainer-workspace-companion.vsix` 同梱）がリモート側でファイル閲覧・検索・診断読み取り・テスト検証（`trainer.remote.verify`）を代行
- **リモート書き込みハードロック**：リモートリポジトリへの直接ソース書き換えは権限層で完全に禁止されます

<p align="center">
  <img src="assets/screenshots/ja-JP/settings-workspace.png" alt="ワークスペース設定と統一 LibraryRoot" width="380" />
</p>

---

## 比較

| 観点 | Vibe ツール | チャット IDE | 暗記カードアプリ | **Trainer** |
|---|---|---|---|---|
| リポジトリのファイルを変更する | ✅ | ✅ | ❌ | ❌（`<ProjectRoot>` 厳格読み取り専用） |
| 実コードに対する検証 | ❌ | ❌ | ❌ | ✅ 7 言語サンドボックス + Testing + Remote-SSH |
| セッションをまたぐ記憶 | ⚠️ コンテキスト依存 | ⚠️ 要約 | ✅ | ✅ `<LibraryRoot>` 配下の SQLite FTS5 + Qdrant + `SOUL.md` |
| Git リポジトリを汚さない | ⚠️ ファイル混入 | ⚠️ | n/a | ✅ 単一 `<LibraryRoot>`、リポ書き込みゼロ |
| FSRS 間隔反復 | ❌ | ❌ | ✅ | ✅ 実装集中時の自動抑止付き |
| ブラウザ Side Panel & キャプチャ | ❌ | ❌ | ⚠️ クリッパー | ✅ ワンクリックデスクトップ `.zip` + Side Panel + Cookie 同期 |
| 権限レベル & OS サンドボックス | ❌ | ⚠️ 基本 Trust | ❌ | ✅ 6 段階 + `sandbox-exec`/`bwrap` + リモート書込ロック |
| 公開テストスイート | クローズド | クローズド | クローズド | ✅ **5,095 ケース**（`3,077` pytest + `1,883` ホスト + `135` E2E） |
| 多言語対応 | ⚠️ | ⚠️ | ⚠️ | ✅ **8 言語**（CI 完全性ゲート保証） |

> 他のツールは「コードを書く速度」を上げます；**Trainer は「書いたものを自分の力にする」ツールです。**

---

## 5分デモ

1. **T+0:00 — Trainer を開く**：左バーのアイコンを押せば設定の壁なしでそのまま **対話** に入れます。
2. **T+0:30 — モデル接続**：**設定 → 接続** でプロトコル・URL・モデル・キーチェーン API キーを入力し（ローカルプロキシが 502 を返す場合は **システムプロキシを無視（直接接続）** を選択）、**接続テスト**。
3. **T+1:30 — 原理講義とコードガイドを依頼**：たとえば *「Scaled Dot-Product Attention が sqrt(d_k) で割る理由を状態フローで説明して Markdown ノートに保存して」* — `<LibraryRoot>/Trainer Library/` へ即保存されます。
4. **T+2:30 — インライン練習に挑戦**：チャット内の **FocusedPractice** カードを展開し、手元のソースを編集しながら画面下部の**同じ 1 つの入力欄**で回答やヒントをやり取りします。
5. **T+4:00 — 実ファイル検証 & FSRS 記録**：**現在のファイルを検証**（または Remote-SSH 検証）を実行すると、**理解／実装／デバッグ／転移**の習熟状態が進み、次回の FSRS 復習日が組まれます。
6. **T+5:00 — 学習ドロワーで確認**：右上の本アイコンで **現在の目標**・**期限の練習**・**4 セグメント能力バー** を一望できます。

---

## なぜ使い心地が違うのか

### 正直な失敗表示 & プロキシ直連バイパス
- 未知のゲートウェイを黙って OpenAI 互換と決めつけません
- **システムプロキシを無視（直接接続）** を接続プロファイル単位で切り替え、ローカル `HTTP_PROXY` / `HTTPS_PROXY` 起因の 502／タイムアウトを回避
- 空ストリームや認証不備はスピナーで誤魔化さず具体的な復旧アクションを提示

### エンドポイント速度テスト & 6 段階思考強度制御
- 複数候補 URL をウォームアップ除外込みで並列計測し、ワンクリックで最速ルートを採用
- **6 段階モデル思考強度**（`auto` / `off` / `low` / `medium` / `high` / `xhigh` + 任意のカスタムトークン予算）を設定画面とコンポーザのモデルメニュー両方から切り替え可能。OpenAI Chat・OpenAI Responses・Anthropic Messages・Gemini の全 4 プロトコルと実測済みモデル能力へ的確にマッピングします

<p align="center"><img src="assets/feat-speed.png" alt="エンドポイント速度テスト" width="720" /></p>

### 統合ライブラリ `<LibraryRoot>`
- PDF（`PyMuPDF`）、Web（`Trafilatura`）、DOCX（`mammoth` / `MarkItDown`）、および自動生成された講義ノートを一括管理
- ローカルフィルタ、数式・図表付き Markdown プレビュー、復元可能ゴミ箱、ワンクリック対話引用に対応

<p align="center"><img src="assets/feat-library.png" alt="統合ライブラリ" width="720" /></p>

### ブラウザ拡張キャプチャ・ワンクリック `.zip` & Side Panel（`browser-extension/`）
- **ワンクリック自動化デスクトップ `.zip`**：VS Code 設定から 1 クリックで再起動耐性ハンドシェイク入りの `~/Desktop/trainer-browser-capture.zip` を生成・Finder/Explorer でハイライトし、`chrome://extensions` / `edge://extensions` を自動起動してドラッグ＆ドロップだけで自動ペアリング完了
- **Web / PDF / GitHub キャプチャ + Side Panel**：Web ページ・arXiv PDF・GitHub リポジトリ・選択テキストを `<LibraryRoot>/Trainer Library/` や入力欄下書きへ即投入（オフライン FIFO キュー＋8 言語フル機能 Side Panel 完備）
- **サイト直接ログイン & ワンクリック Cookie 同期**：ログイン必須の論文・講座ページもファイル書き出し不要 — VS Code から **サイトで直接ログイン（推奨）** するか、ログイン済みタブで拡張ポップアップのトップ画面にある **このサイトのログイン Cookie を取り込む** を 1 クリック（`~/.trainer/runtime/` へ `0o600` で安全保存）

<p align="center">
  <img src="assets/screenshots/ja-JP/browser-capture.png" alt="Trainer Capture ブラウザ拡張ポップアップ" width="320" />
</p>

### MCP 外部ツール連携（`docs/mcp.md`）
- `TRAINER_MCP_SERVERS` 環境変数で有効化する stdio 型 **MCP クライアント** が GitHub / Gitee 等のツールを ReAct ループへ統合（同一の 6 段階権限ゲート適用）— 詳細は [`docs/mcp.md`](docs/mcp.md)

---

## アーキテクチャ

### システム構成図

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Trainer サイドバー (ローカル)│    │  Remote-SSH 環境 (リモート)     │ │
│  │  React 18 + Zustand (8言語)  │    │  remote-extension (Companion)  │ │
│  │  対話 / 資料 + 学習ドロワー   │◄──►│  読取専用参照 / 検索 / 診断 /  │ │
│  └──────────────┬───────────────┘    │  検証テスト実行のみ            │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (OS キーチェーン)    │
│  │  CommandRegistry · Workspace │  • Testing API → 実テスト検証報告     │
│  │  Gateway · Sidecar Manager   │  • Browser Extension MV3 ブリッジ     │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + SSE ストリーム                     │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  FastAPI Sidecar (Python)    │───►│  単一統合ルート <LibraryRoot>  │ │
│  │  • 統一エージェント + Pi     │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (ノート等) │ │
│  │  • 6段階思考 + 4プロトコル計測│    │  • .trainer/runtime/           │ │
│  │  • FSRS + 単調検証フック     │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • OS サンドボックス + 権限   │    │    チェックポイント · EventLedger│ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### ディレクトリ構成（実測値）

| ディレクトリ | 内容 | 実測規模（`v1.6.7`） |
|---|---|---|
| `extension/src/` | VS Code ホスト：コマンド、SecretStorage、WorkspaceGateway、Sidecar 管理、デスクトップ `.zip` パッケージャ | `99` TS ファイル（`59,845` 行） |
| `extension/webview/src/` | React ワークベンチ：2 入口、ドロワー、単一入力欄、Thinking & ツールタイムライン、Shiki/KaTeX/Mermaid、8 言語 | `247` TS/TSX/CSS ファイル（`128,728` 行） |
| `extension/tests/` | `node:test` スイート：ホスト、共有ガバナンス、i18n、ブラウザ拡張自動更新・`.zip`、セキュリティ | `212` テストファイル · **`1,883` テスト** |
| `server/app/` | FastAPI sidecar：統一 `_execute_turn_events` + Pi ハーネス、`IdentityService`（`SOUL.md`）、`PersonalMemoryService`（5 種/FTS5）、FSRS、7 言語検証器、OS サンドボックス | `260` Python ファイル（`178,627` 行） |
| `server/tests/` | `pytest` バックエンドテスト（API、Pi ハーネス、アイデンティティ／記憶、教育カーネル、プロバイダ、権限） | `148` テストファイル（`156` `.py`）· **`3,077` テスト** |
| `shared/src/` | Host・Webview・テストで共有する決定論的ガバナンス＆48 プロバイダカタログ | `52` TS ファイル（`23,248` 行） |
| `remote-extension/src/` | Remote-SSH Companion (`extensionKind: ["workspace"]`) | `2` TS ファイル（`1,450` 行） |
| `browser-extension/` | Chromium MV3 ポップアップ、オフラインキュー、ワンクリック Cookie 同期、コンテキストメニュー、Side Panel | `8` ソースファイル（`7,536` 行） |
| `extension/bundled/` | 軽量化 PyInstaller 凍結 sidecar & `trainer-workspace-companion.vsix` | VSIX パッケージ約 `86 MB`（`darwin-arm64`） |

### 統一スナップショット契約（`WorkbenchSnapshot`）

すべての主要状態 HTTP ルートは **`WorkbenchSnapshot`**（`server/app/core/models.py` 内のトップレベル `39` フィールド、実測 `latest_token_usage`・関係成熟度・学習状態を含む）を返し、`snapshot_revision` により差分同期します。

---

## 安全モデル

- **API キーは OS キーチェーン / VS Code `SecretStorage` のみ** — リポジトリ・`<LibraryRoot>`・ログへ平文保存しません（`npm run verify:credentials`）
- **VS Code Workspace Trust を fail-closed で強制** — 未信頼ウィンドウではファイル検査・検証を遮断
- **非対称デュアルスペース権限 & OS カーネルサンドボックス**（`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`）：`<ProjectRoot>` は既定で厳格な読み取り専用（Remote-SSH 環境では書き込みを無条件ロック）、`<LibraryRoot>` 内の `library_exec` は OS カーネルサンドボックス（macOS `sandbox-exec` / Linux `bwrap`）下で fail-closed に実行され、プロセスグループ全体の停止とストリーム出力上限を強制します
- **復元可能なゴミ箱 + `<LibraryRoot>`**：削除してもゴミ箱へ移動し、開発リポジトリへ隠し設定やキャッシュを一切残しません
- **純粋 JSON スキル共有**：スキーマ／文字数検査のみ、動的コード実行なし
- **テレメトリは既定オフのオプトイン**：コードやパス・プロンプトは一切送信しません

---

## 品質ゲート

> 以下の数値はすべて `main` ブランチ（`v1.6.7`）で直接計測した実績です：

| ゲート | 対象と検証結果 | コマンド |
|---|---|---|
| **サーバーテスト (`pytest`)** | **148 テストファイル（`156` `.py`）· 3,077 テスト**（`0` 失敗） | `npm run test:server` |
| **拡張機能テスト (`node:test`)** | **212 テストファイル · 1,883 テスト**（`1,883` 合格、`0` 失敗） | `npm run test:extension` |
| **Playwright E2E スイート** | **14 Playwright spec · 135 E2E ケース**（`135` 合格） | `npm run test:e2e` |
| **静的解析 & 型検証** | `ruff check` (`0`) · `pyright` (`0`, `server/app` & `server/tests`、`type: ignore` ゼロ) · CSS + `tsc` (`0`) | `npm run check && npm run verify:server-pyright` |
| **i18n 完全性ゲート** | **181** `appUiCopy` + **196** `settingsText` + **306** `hostCommandCopy` + **675** ホストブロック × **8 言語**（欠損 0） | `npm run verify:i18n` |
| **語彙・機密スキャン** | ソース **363 ファイル**異常なし · リポジトリ **6,089 ファイル**平文キー 0 件 | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **ブラウザ拡張整合性** | ソース＋ステージ済みバンドル検証（`5` スクリプト、`9` アセット、`8` 言語、整合性 OK） | `npm run verify:browser-extension:artifacts` |
| **CI リリースビルド対象** | **3 デスクトップ基盤**：`darwin-arm64`、`linux-x64`、`win32-x64` | `.github/workflows/release.yml` |

*（注：最終的な人手による教育品質受領確認 `T-0028` は [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md) にて手動ゲートとして管理しています。）*

---

## i18n · 8言語

UI、設定画面、ホスト通知、ブラウザ拡張機能、README が **8 言語** で並行提供されています：

`zh-CN` · `en-US` · `es-ES` · `fr-FR` · `de-DE` · `ja-JP` · `ko-KR` · `pt-BR`

`npm run verify:i18n` によって欠損・他言語混入が自動検証されます（`extension/webview/src/lib/i18n/copy.ts`）。

---

## 謝辞

- **ランタイム & HTTP**：[FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **メモリ・FSRS・取り込み**：[py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **フロントエンド & 描画**：[React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **テスト & パッケージ**：[pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **教授法の着想元**：状態フロー重視の直観的解説スタイルは AI 技術発信者 **[RethinkFun](https://rethink.fun)** 氏の教え方に触発されています · [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **ビジュアルアセット**：**[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** で生成（`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`）

---

## ライセンス

[MIT](LICENSE)

---

## Trainer の引用

```bibtex
@software{trainer2026,
  title  = {Trainer: A Long-Term Coding Coach Living in Your Editor},
  author = {AI-yyf and contributors},
  year   = {2026},
  url    = {https://github.com/AI-yyf/trainer},
  note   = {v1.6.7}
}
```

---

<div align="center">

**// AIを鍛える · AIとともに成長する**

`v1.6.7` · コーヒーと FSRS、RethinkFun State-Flow 教育カーネル、自動テスト、そしてリポジトリを書き換えずに自由に教えるコーチで作られています。

</div>
