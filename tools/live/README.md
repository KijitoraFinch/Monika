# Monika Live

Agent が作る Link を眺める、ローカルのライブ可視化です。Node.js 22 以降と Monika を使います。追加パッケージのインストールは不要です。

```sh
node tools/live/server.mjs /path/to/project
```

表示先は **http://127.0.0.1:4317**。Monika が PATH にない場合は `--monika /absolute/path/to/monika`、ポートを変える場合は `--port 4320` を指定します。`monika init` 前のプロジェクトでも起動でき、Sidecar ができると追従します。Ctrl+C で終了します。

Resource／RegionSelector の切り替え、ノードや Link の選択、ドラッグ、ズーム、検索、時間軸の移動ができます。`LIVE` で現在へ戻ります。履歴の再生は一時停止ボタンから。`0` は全体表示、`/` は検索、`F` は全画面です。

実況欄は Agent がコメントを送ったときだけ表示します。

同じ Sidecar 内の案件を分けて表示する場合は、起動前に `.monika-live/projects.json` を用意します。例:

```json
[
  { "id": "lighting", "title": "照明", "directories": ["projects/lighting"] },
  { "id": "game", "title": "ゲーム", "directories": ["projects/game"] }
]
```

上部の選択欄で案件を切り替えられ、`http://127.0.0.1:4317/?project=lighting` で直接開けます。指定ディレクトリ内の Resource が source または target にある Link を両端ごと表示します。グラフ・件数・履歴を絞り、実況は `focus` がその案件の Link を指すものを表示します。対象のない実況は全体表示だけに表示します。これは表示範囲の切り替えであり、Sidecar や Agent の作業環境の分離ではありません。設定を変更したらサーバーを再起動します。

新規・更新された Link が短く動き、Capture を持つ端点には小さな印が付きます。グラフ更新では Resource を観測しません。ノードや Link にホバーすると `monika read` で指定箇所を読み取り、内容を表示します。検査は実行しません。Agent の説明は Agent の説明として表示します。

ノードのホバーでは参照位置を選択でき、Link のホバーでは参照元と参照先を並べて表示します。クリックするとプレビューを固定できます。ローカルの入力が Observation と一致するときは元の行番号も表示します。`現在` は現在の設定での解決結果、`Capture` は保存内容です。時間軸で過去へ移動しても、`現在` のプレビューは当時の内容を再現するものではありません。

## Agent から実況する

実装する Agent に、通常の Monika 利用に加えて次を渡せます。パスは実際の環境に置き換えてください。

> 仕様・設計判断・実装・テストの関係を Monika の Link に記録してください。意味のある区切りごとに、`node /path/to/Monika/tools/live/present.mjs /path/to/project --headline "短い実況" --summary "今の判断を一、二文で" --focus LINK_ID` を実行してください。実況は確認できたことを書き、次に取り組むことと区別してください。関係を短く伝える表示名が必要なら、下の JSON 形式で label と summary を更新してください。Link の記録と表示用データは別です。

```sh
node tools/live/present.mjs /path/to/project \
  --headline '範囲読み取りの競合検査を追加' \
  --summary '範囲読み取りにも競合検査が必要。設計判断を実装とテストへ結び付けた。' \
  --focus range-conflict --focus phantom-test
```

Link ID ごとの表示名・要約は JSON で追加できます。既存の表示設定と統合されます。

```sh
node tools/live/present.mjs /path/to/project --json <<'JSON'
{
  "title": "Serializable MVCC",
  "headline": "範囲読み取りの競合検査を追加",
  "summary": "点の読み取りと範囲の読み取りを、同じ競合検査へつないだ。",
  "focus": ["range-conflict"],
  "links": {
    "range-conflict": {
      "label": "ファントムを防ぐ",
      "summary": "読み取った範囲への挿入を、コミット時の競合として検出する。"
    }
  }
}
JSON
```

`focus: []` で注目先を解除できます。表示用の `label` と `summary` は任意です。指定がない Link は注釈の `relation` や短い文字列を表示し、JSON の全文は選択した Link の詳細から開けます。表示名の自動生成は文字列の抜粋であり、LLM による意味の要約は行いません。意味の要約は実装 Agent が渡します。

## リハーサル

Monika 自身のソースのコピーと、実際の Sidecar を使うサンプルです。新しい空ディレクトリを指定してください。

```sh
mkdir -p .playground/live-demo
node tools/live/server.mjs .playground/live-demo --monika "$PWD/target/debug/monika"
```

別ターミナルで実行すると、約23秒かけて Link と実況が増えます。

```sh
node tools/live/demo.mjs .playground/live-demo \
  --monika "$PWD/target/debug/monika" --play
```

`target/debug/monika` は `cargo build --locked` で生成します。インストール済み Monika を使うなら両コマンドの `--monika` を省略できます。

## 記録と検証

表示設定は対象プロジェクトの `.monika-live/presentation.json`、履歴は `.monika-live/session.jsonl` に保存します。再起動後も履歴を読めます。ブラウザが扱うのは直近300件です。プロジェクトの `.gitignore` に `.monika-live/` を追加すると、実況と履歴を作業データとして分けられます。

Sidecar の編集途中や不正な入力は画面にエラーとして表示し、最後の有効な記録を残します。ファイルが修正されると追従を再開します。サーバーは `127.0.0.1` にのみ接続を受け付け、HTTP 経由では読み取りだけを提供します。

```sh
cargo build --locked
node --test tools/live/test/*.test.mjs
# 別の実行ファイルを検証する場合:
MONIKA_BIN=/absolute/path/to/monika node --test tools/live/test/*.test.mjs
```
