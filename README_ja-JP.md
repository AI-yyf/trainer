<div align="center">

<img src="assets/banner.png" alt="Trainer — VS Code とブラウザに住む AI 学習コーチ" width="100%" />

# Trainer

### 「なんとなくバイブコーディング」から卒業しよう。VS Code とブラウザで、本物のエンジニアリング力を鍛える。

*実際のプロジェクトを読み取りつつコードは一切書き換えず、概念を「自分で書いてテストで検証する実践課題」に変え、忘れかけるタイミングで復習を届ける AI 学習コーチ。*

<p>
  <a href="https://github.com/AI-yyf/trainer/releases"><img src="https://img.shields.io/badge/source-v1.6.8-1f6feb?style=flat-square" alt="バージョン v1.6.8" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea043?style=flat-square" alt="MIT ライセンス" /></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555?style=flat-square" alt="macOS · Windows · Linux" />
  <img src="https://img.shields.io/badge/languages-8%20言語ネイティブ対応-8957e5?style=flat-square" alt="8 言語ネイティブ対応" />
</p>

<p>
  <a href="README.md">English</a> ·
  <a href="README_zh-CN.md">简体中文</a> ·
  <a href="README_es-ES.md">Español</a> ·
  <a href="README_fr-FR.md">Français</a> ·
  <a href="README_de-DE.md">Deutsch</a> ·
  <strong>日本語</strong> ·
  <a href="README_ko-KR.md">한국어</a> ·
  <a href="README_pt-BR.md">Português</a>
</p>

<p>
  <a href="#60-秒でスタート"><strong>ダウンロードとクイックスタート</strong></a> ·
  <a href="#trainer-の実際の画面">画面で見る</a> ·
  <a href="#3-web-のどこでも学べるブラウザ拡張">ブラウザ拡張</a> ·
  <a href="#他のツールとの違い">選ばれる理由</a> ·
  <a href="#プライバシーとセキュリティ">安全性</a>
</p>

</div>

---

## 「AI に全部書かせる」だけでは力がつかない理由

最新の AI コーディングツールは一瞬でコードを書いてくれますが、気づかないうちに基礎力を削ってしまいます。差分を受け入れて機能を出荷しても、2 日後にはゼロから書き直せず、バグが起きても原因を追えません。

**Trainer はその正反対——「あなた自身を強くする」ためのツールです。**

VS Code サイドバーとブラウザのサイドパネルに寄り添い、実際のコードベースを踏まえて直感から数式・実装まで丁寧に解説し、自分の手で解く小さな演習を提案し、本物のテストやコンパイラで検証し、忘却曲線に合わせて復習を届けてくれます。

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-youwrite.png" alt="すべての行を自分の手で書く" width="100%" />
      <p><strong>書くのはいつもあなた自身</strong><br />Trainer は文脈に合わせて教えるためにプロジェクトを読み取りますが、リポジトリのコードは<em>決して書き換えません</em>。</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-verify.png" alt="実コードとテストで検証" width="100%" />
      <p><strong>自己申告ではなく、実テストで検証</strong><br />形だけの「完了」ボタンはありません。7 言語のテスト・コンパイラで実検証し、「ヒントあり」と「自力習得」を明確に分けます。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-memory.png" alt="長期記憶と間隔反復" width="100%" />
      <p><strong>あなたの理解と弱点を本当に覚えている</strong><br />理解・実装・デバッグ・応用の 4 軸で成長を記録し、集中を邪魔しないタイミングで FSRS 間隔反復を提示します。</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-library.png" alt="あなた専用のクリーンな知識フォルダ" width="100%" />
      <p><strong>Git リポジトリを汚さないローカル知識庫</strong><br />講義ノート、クリップした記事、論文 PDF はすべて <code>~/TrainerLibrary</code> に整理。プロジェクト内には隠しファイルを一切残しません。</p>
    </td>
  </tr>
</table>

---

## Trainer の実際の画面

### 1. 原理を深く理解し、そのまま手を動かして定着

アルゴリズムや論文の数式、リポジトリ内の複雑なコードを質問してみてください。Trainer は直感から KaTeX 数式、構文ハイライト付きコード、思考ステップまで透明に解説し、Markdown 講義ノートを自動でライブラリに保存します。

そのまま定着させたいときは、チャット内の**実践カード**を開いてエディタでコードを書き、**現在のファイルを検証**をクリック。**Python・TypeScript・JavaScript・Go・Rust・C・C++** の実装検証に加え、数式導出や論文精読にも対応します。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/coach-teach.png" alt="KaTeX 数式とコードによる深い解説" width="370" />
      <br /><sub><strong>納得感のある解説</strong> — 直感、KaTeX 数式、ハイライトコード、思考過程、ノートの自動保存までひと続き。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/training.png" alt="チャット内の実践カードと実テスト検証" width="370" />
      <br /><sub><strong>テスト検証つきの実践</strong> — 明確な達成条件、段階的ヒント、ワンクリックの実テスト検証。</sub>
    </td>
  </tr>
</table>
</div>

---

### 2. 成長が見える学習ロードマップと個人ライブラリ

**学習ドロワー**を開けば、段階別の目標、期限の来た復習項目、そして **4 次元の習熟度バー**（**理解 · 実装 · デバッグ · 応用**）をひと目で確認できます。

Trainer がまとめた講義ノート、PDF 論文、Web クリップ、プロジェクト参照ファイルはすべて**リソース**に統合。瞬時に検索でき、ゴミ箱からの復元にも対応します。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/plan.png" alt="学習ドロワー：段階目標・復習・4次元習熟度" width="370" />
      <br /><sub><strong>学習ドロワー</strong> — 段階ロードマップ、FSRS 復習キュー、4 次元の実検証済み習熟度。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/resources.png" alt="統合された個人ライブラリ" width="370" />
      <br /><sub><strong>個人ライブラリ</strong> — ノート、PDF、プロジェクト参照を一つのフォルダで一元管理。</sub>
    </td>
  </tr>
</table>
</div>

---

### 3. Web のどこでも学べるブラウザ拡張

**Chrome・Edge・Arc・Brave・Opera・Vivaldi** 対応の**ブラウザ拡張＆サイドパネル**と連携：

- **ブラウザのサイドパネルでそのまま質問**：arXiv 論文や公式ドキュメント、GitHub リポジトリを読みながら、VS Code プロジェクトと同期した状態で Trainer に質問できます。
- **ワンクリックでライブラリ保存（Cookie アクセスなし）**：Web 記事、選択範囲、PDF を 1 クリックで保存。サイトの Cookie を読み取ったり同期したりすることはありません。
- **一度入れれば、あとはずっと自動更新**：設定から固定フォルダ `~/.trainer/browser-capture` を一度読み込むだけで、今後の Trainer アップグレード時にブラウザ拡張も自動で同期・更新されます。

<div align="center">
<table>
  <tr>
    <td align="center" width="54%">
      <img src="assets/screenshots/ja-JP/settings-browser.png" alt="設定画面の自動更新対応ブラウザ拡張ガイド" width="370" />
      <br /><sub><strong>一度の導入でずっと自動更新</strong> — 設定から固定フォルダを準備して一度読み込むだけ。</sub>
    </td>
    <td align="center" width="46%" valign="middle">
      <img src="assets/screenshots/ja-JP/browser-capture.png" alt="ブラウザ拡張ポップアップ" width="280" />
      <br /><sub><strong>ブラウザポップアップ</strong> — サイドパネル起動やページ／PDF 保存を 1 クリックで。</sub>
    </td>
  </tr>
</table>
</div>

---

### 4. 好きな AI モデルを自由に選び、`$` スキルで指導をカスタマイズ

- **47 種類のプロバイダーを内蔵**：OpenAI、Anthropic、Gemini、DeepSeek、Kimi、MiniMax、Qwen、OpenRouter、Ollama、LM Studio、Azure AI Foundry、AWS Bedrock、カスタム OpenAI 互換 API に対応。
- **快適な接続設定**：システムプロキシ迂回、エンドポイント速度テスト、思考強度スライダー、リアルタイムのコンテキスト残量リングを搭載。
- **`$` クイックスキル**：入力欄に `$` を打つだけで原理解説・徹底深掘り・コードレビュー・図解生成などを呼び出せ、独自スキルの作成・共有も可能です。
- **狭いサイドバー＆ Remote-SSH 対応**：340px 幅でも見やすく、**VS Code Remote-SSH** でもそのまま使えます。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/settings-connected.png" alt="設定画面のモデル接続ステータス" width="370" />
      <br /><sub><strong>好きなモデルを自由に</strong> — 接続確認・モデル切替も直感的。API キーは OS キーチェーンに安全保管。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/ja-JP/skill-deck.png" alt="入力欄の $ スキルパレット" width="370" />
      <br /><sub><strong><code>$</code> スキルパレット</strong> — 内蔵または自作の学習ワークフローを瞬時に呼び出し。</sub>
    </td>
  </tr>
</table>
</div>

---

## 60 秒でスタート

1. **VS Code に Trainer をインストール**：**[GitHub Releases](https://github.com/AI-yyf/trainer/releases)** からお使いの OS 用 `.vsix`（`macOS Apple Silicon` / `Windows x64` / `Linux x64`）をダウンロードし、**拡張機能 → `⋯` → VSIX からインストール…** を選択。*（Python や Node の事前構築は不要です。）*
2. **AI モデルを接続**：**Trainer → 設定 → 接続** で **47 プロバイダー**から選ぶ（または URL と API キーを入力）→ **テスト** をクリックして開始。
3. **（任意）ブラウザ拡張を追加**：**設定 → ブラウザ拡張** で**自動更新フォルダを準備**をクリック → `chrome://extensions`（または `edge://extensions`）で**デベロッパーモード**を ON → **パッケージ化されていない拡張機能を読み込む** で `~/.trainer/browser-capture` を選択。

---

## 他のツールとの違い

| 求めていること | AI コーディングエージェント | 一般の AI チャット | 単語帳アプリ | **Trainer** |
|---|:---:|:---:|:---:|:---:|
| 自分の手で書いて実力を伸ばせる | — | 自己管理 | — | **対応（リポジトリは読み取り専用）** |
| 実際のコードと資料を自動把握 | 対応 | コピペが必要 | — | **対応（自動・リアルタイム）** |
| 実テストとコンパイラで習熟を検証 | AI が実行 | — | 自己採点 | **対応（7 言語＋評価基準）** |
| 弱点を記憶し最適な間隔で復習 | — | — | 手動作成 | **対応（FSRS 自動＋4 次元習熟度）** |
| VS Code とブラウザの両方で使える | エディタのみ | Web のみ | 単体アプリ | **対応（サイドパネル＋1 クリック保存）** |
| Git リポジトリを 100% クリーンに維持 | コードを変更 | 該当なし | 該当なし | **対応（隠しファイルゼロ）** |

---

## プライバシーとセキュリティ

- **コードリポジトリは厳格に読み取り専用**：Trainer は指導と検証のために読むだけで、一時ディレクトリ内で検証を実行します（macOS `sandbox-exec`・Linux `bwrap` ではカーネルレベルの読み取り専用保護を適用、Windows ではカーネル保護なしの一時コピー分離として正直に報告）。ソースコードを書き換えたり隠しフォルダを置いたりしません。
- **API キーを安全に保護（Cookie 読み取りなし）**：API キーは VS Code の `SecretStorage` に保存し、平文でディスクに書き出しません。ブラウザの Cookie を読み取ったり保存・同期したりすることはありません。
- **OS サンドボックスで守られた学習環境**：学習ライブラリ内のコマンド実行は macOS（`sandbox-exec`）と Linux（`bwrap`）でカーネルサンドボックス下に制限され、カーネルサンドボックスのない Windows では fail-closed（`echo` 以外は無効）になります。
- **デフォルトでテレメトリ完全オフ**：明示的に有効化しない限り無効。ソースコードやパス、プロンプトは一切送信されません。
- **ロックインなし**：ノートや資料はすべて `~/TrainerLibrary` 内の標準ファイルとして自分の手元に残ります。

---

<details>
<summary><strong>開発者向け — アーキテクチャ・ソースからのビルド</strong></summary>

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer
npm install && npm --prefix extension install && npm --prefix extension/webview install
uv sync --project server --frozen --extra dev --python 3.12
npm run build && npm run verify
```

詳細な設計と自動検証ゲート（`v1.6.8`）は [`AGENTS.md`](AGENTS.md) をご覧ください。

</details>

---

## ライセンス

**[MIT ライセンス](LICENSE)** で公開されています。**[RethinkFun](https://rethink.fun)** の状態フロー指導法と **[py-fsrs](https://github.com/open-spaced-repetition/py-fsrs)** の間隔反復アルゴリズムに着想を得ています。

<div align="center">

**Train Your AI · Grow With Your AI**

</div>
