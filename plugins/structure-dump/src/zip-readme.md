# Structure Dump の書き出し (schema: dump-v3)

Figma プラグイン Structure Dump が書き出した ZIP の読み方。
AI (Claude Code 等) が最初に読む前提で書いている。

## 読む順番

1. `index.json` で、セクションと画面フレームの一覧を見る。
   `meta.images` が `both` でなければ、構造か画像の片方しか入っていない (下の「index.json」の `meta.images`)。
2. 実装する画面を 1 枚ずつ選び、その `.json` (構造) と `.png` (見た目) をセットで読む。
3. 画面の間の注記・矢印が要るときは、そのセクションの `_section.json` を読む。
   ただし `GROUP` にまとめた矢印や、部品の `INSTANCE` は、`_section.json` ではなく画面フレームとして `index.json` に載る (下の「何が画面フレームになるか」)。
4. 画像の中身が要るときは、ノードの `fills[].imageRef` を `index.json` の `assets` で引き、`assets/` のファイルのパスを得る (引けないときは、下の「index.json」の `assets`)。
   アイコンなどのベクターは、ノードの `svg` が `assets/svg/` の SVG ファイルを指す。
5. デザイントークンが要るときは、`variables.json` (Variables の全モードの値) と `styles.json` (名前付きスタイルの中身) を読む。
   ノードの `variables` と `styles` には名前が入っているので、それで引く。
   どちらも大きくなりやすい (数百 KB) ので、頭から全部は読まず、名前で検索して要る要素だけを読む (例: `jq '.collections[].variables[] | select(.name == "function/primary")' variables.json`)。

ZIP 全体を一度に読み込む必要はない。
画面 1 枚ぶんの json と png を組で扱うのが最も精度が出る。

## ZIP の構成

```
README.md                            このファイル
index.json                           セクション → 画面フレームの一覧
<セクション>/<フレーム名>.<id>.png    画面フレームのスクリーンショット (倍率は meta.screenshotScale)
<セクション>/<フレーム名>.<id>.json   その画面フレーム以下の構造
<セクション>/_section.json           画面フレームでもセクションでもない子 (テキスト・矢印など) の構造
<フレーム名>.<id>.png / .json         直接選ばれたノード・ページ直下のノード (ZIP 直下)
variables.json                       ファイル全体の Variables (コレクション・モード・全モードの値)
styles.json                          名前付きスタイル (ファイルのスタイルと、使われていたライブラリのスタイル)
assets/<imageRef>.<拡張子>           image fill の元画像 (index.json の assets から引く)
assets/svg/<id>.svg                  ベクターだけのノードの SVG (ノードの svg から引く)
```

- セクションのディレクトリ名は `<セクション名>.<id>`。
  ネストしたセクションはディレクトリもネストする (`Flow-A.1-2/Sub.3-4/...`)。
- 名前の中の空白・制御文字と `/ \ : * ? " < > |` は `-` に置き換え (連続は 1 つにまとめる)、40 字で切る。
  先頭の `.` は取る。
  最初の `.` より前が Windows の予約名 (`CON`・`PRN`・`AUX`・`NUL`・`COM1`〜`COM9`・`LPT1`〜`LPT9`) なら、先頭に `_` を付ける (`CON.notes` → `_CON.notes`)。
  空になった名前は `node` にする。
  id の `:` などは `-` に置き換える (`12:34` → `12-34`)。
  同名のフレームも id で区別されるので、ファイル名は衝突しない。
- パスは名前から作るので、ノードの特定には json 内の `id` を使う。

### 何が画面フレームになるか

判定は Figma のノードの型だけで決まり、大きさは見ない。

| 置き場所 | 型 | 扱い |
|---|---|---|
| セクション直下の子 | `FRAME`・`INSTANCE`・`COMPONENT`・`GROUP` | 画面フレーム (png + json) |
| セクション直下の子 | `SECTION` | ネストしたセクション (ディレクトリ) |
| セクション直下の子 | それ以外 (`VECTOR`・`LINE`・`TEXT`・`COMPONENT_SET` など) | そのセクションの `_section.json` |
| 直接選ばれたノード・未選択時のページ直下のノード | `SECTION` | セクション (ディレクトリ) |
| 直接選ばれたノード・未選択時のページ直下のノード | それ以外 (型とサイズを問わない) | ZIP 直下の画面フレーム (png + json) |

プラグインはデータを落とさないので、アイコンのような小さい `FRAME` や部品の `INSTANCE`、矢印をまとめた `GROUP` も画面フレームとして出る。
画面でないものは読む側で除く (`index.json` の画面フレームの `type`・`componentSetName`・`width` / `height`・名前で見分ける)。

`_section.json` に入る子が無いセクションには `_section.json` が無い。
非表示のノードは出ない。
ただし、コンポーネントのプロパティで出し入れする子は、非表示でも `visible: false` を付けて構造に残る (下の「ノードの読み方」)。
直接選ばれたノード (未選択時はページ直下のノード) が非表示で除かれたときは、`meta.warnings` に残る。

セクションの中のノードを、そのセクションを選ばずに直接選んだ場合も、ZIP 直下に置かれる。
このとき json の `section` は `null` になる。

## 座標

座標は 2 種類あり、画面フレームにもセクションにも付く。

- `x` / `y`: ノードの原点 (回転前の左上) の、Figma 上の親に対する相対座標。
  セクション直下の子ならセクション、ページ直下のノードならページに対する値になる。
  直接選ばれたノードの親は、出力に含まれないことがある (フレームの中の部品を選んだ場合など)。
- `absoluteX` / `absoluteY`: ノードの原点 (回転前の左上) のページ座標。
  回転したノードでも、外接矩形の左上ではない。
  そのため、ノード自身が回転していても「親の `absoluteX` + `x` = `absoluteX`」が成り立つ。
  親 (セクションなど) が回転している場合は、`x` / `y` が親の回転した座標系での値になるので、この式は成り立たない。

ここでの「親」は、GROUP と BOOLEAN_OPERATION を飛ばした外側の container (FRAME・COMPONENT・COMPONENT_SET・INSTANCE・SECTION・ページ) を指す (Figma の仕様)。
GROUP の子の `x` / `y` は GROUP ではなく外側の container に対する値なので、`group.x + child.x` のように足さない。

画面どうしの位置関係 (遷移の並び・矢印の向き先) を見るときは、絶対座標を比べる。

## index.json

```
{
  "meta": { "fileName", "pluginVersion", "schemaVersion": "dump-v3", "exportedAt", "scope", "screenshotScale", "images", "maskedFrames", "warnings": [] },
  "sections": [ <セクション> ],
  "frames": [ <画面フレーム> ],
  "assets": { "<imageRef>": "assets/<imageRef>.<拡張子>" }
}
```

- `meta.scope`: `selection` (選択を書き出した)・`page:<ページ名>` (ページ直下を書き出した)・`nodes` (Local Bridge への依頼で id を指定したノードを書き出した。Structure Dump のメニューからの書き出しでは出ない) のどれか。
  `nodes` のときは、指定したノードが「直接選ばれたノード」と同じ扱いになる。
- `meta.screenshotScale`: スクリーンショットの倍率 (`2` か `1`)。
  png は画面フレームの枠で切って書き出すので、png のピクセル数は枠の大きさにこの倍率を掛けて端数を切り上げた値になり、png の左上は枠の左上に当たる。
  json の `width` / `height` は小数 2 桁に丸めてあるので、そこから計算すると 1 ピクセル違うことがある。
  正確なピクセル数は png から読む。
  座標を png のピクセルに当てるときは、座標にこの倍率を掛ける。
  画面フレームが回転しているときは、png は回転後の外接矩形の大きさになり、左上も外接矩形の左上になるので、座標に倍率を掛けても合わない。
  回転は、画面フレームの json の `rotation` で分かる。
  親だけが回転しているときは `rotation` に出ない。png のピクセル数が `width` / `height` から計算した値と 2 ピクセル以上違えば、回転している。
  枠の外にはみ出した描画 (横スクロールの続き・影など) は png に入らない。
  はみ出しがあったフレームは `meta.warnings` に出て、はみ出した部分のノードは json にある。
- `meta.images`: 構造と画像のどちらを入れたか。`both` (構造と画像)・`none` (構造だけ)・`only` (画像だけ) のどれか。
  Structure Dump のメニューからの書き出しは常に `both`。
  `none` / `only` は、Local Bridge への依頼で指定したときだけ出る。
  - `none`: 画面フレームの png・`assets/` の画像・`assets/svg/` の SVG が無い。
    `index.json` の画面フレームに `png` キーが無く、`assets` は空。ノードに `svg` キーが無い。
    ノードの `fills[].imageRef` は残るが、`assets` では引けない (取得の失敗ではないので `meta.warnings` にも出ない)。
    `meta.screenshotScale` には依頼の倍率が入るが、png は無い。
  - `only`: 画面フレームの json・`_section.json`・`variables.json`・`styles.json`・`assets/svg/` の SVG が無い。
    `index.json` の画面フレームに `json` キーが無く、セクションに `sectionJson` キーが無い。
    画面フレームの一覧 (`id`・`name`・`type`・`componentName`・`componentSetName`・`png`・座標と大きさ) と `assets` は、`both` と同じに読める。
    構造の json が無いので、`assets` の画像がどのノードのものかは引けない。
    `only` でも、画像の素材を集めるために構造は読み取る。そのため、読み取りの警告は `meta.warnings` に残る。
    読み取りに失敗すると書き出し全体が止まり、画像だけを出すことはしない。
- `meta.maskedFrames`: 人が「AI に画像を渡さない」をオンにした Local Bridge からの書き出しにだけある。
  値は、画像 (写真などの塗り) の所を灰色に塗りつぶして png を描き直した画面フレームの id の配列。
  画像を含むかもしれない画面フレームも描き直すので、id があっても画像を含むとは限らない。
  描き直した png が 1 枚も無ければ空の配列になる (`meta.images` が `none` のときと、描き直しに失敗したときを含む)。
  - 塗りつぶした灰色はデザインの色ではない。透明な部分のある画像も四角い灰色になる。
  - 描き直した png は Figma が描いたものではないので、影・ぼかし・合成モード・文字の縁がほかの png と少し違うことがある。
    面ごとに塗りを付けたベクターは png に出ない (構造の json にはノードがある)。
  - 元画像は入らず、`assets` は空。ノードの `fills[].imageRef` は残るが、`assets` では引けない (取得の失敗ではないので `meta.warnings` にも出ない)。元画像が要るなら、人に頼む。
  - 塗りつぶせなかった画面フレームは `png` キーが無く、理由が `meta.warnings` にある。
- `meta.warnings`: 次のものが 1 行ずつ入る。
  - 書き出し中に起きた失敗 (スクリーンショット失敗・空の PNG・画像の取得失敗・コンポーネント情報の読み取り失敗など)
  - 非表示のため除外したノード (`非表示のため除外: <name> (<id>)`)
  - ZIP 内パスが 200 文字を超えたもの (`パスが長い (N 文字): <path>`。展開先によってはパス長の上限に当たる)
  - 枠の外に描画があり、png を枠で切った画面フレーム (`枠の外に描画があり、png は枠で切った: <name> (<id>)`)
  - SVG の書き出しに失敗したノード (`SVG の書き出しに失敗: <name> (<id>): <理由>`・`SVG の元のコンポーネントを取れない: <name> (<id>)`・`非表示のため SVG を書き出せない: <name> (<id>)`)
  - 引けなかった変数・スタイル・コンポーネント・モード (`変数を引けない: <id>`・`スタイルを引けない: <id>`・`コンポーネントを引けない: <id>`・`変数のモードを引けない: …`)。同じ id は 1 行だけ
  - 値を解決できなかった変数 (`変数の値を解決できない: <変数名>: <理由>`)・コレクションを引けず variables.json に入らなかった変数
  - 変数やスタイルの一覧を取れなかったとき (`<一覧の名前>の取得に失敗: <理由>`)
- `sections`: トップレベルのセクション。document 順に並ぶ。
- `frames`: ZIP 直下に置いた画面フレーム (直接選ばれたノード・ページ直下のノード)。
- `assets`: ノードの `fills[].imageRef` → ZIP 内の画像ファイルのパス。
  書き出せた画像だけが入る。
  `meta.images` が `none` のときと `meta.maskedFrames` があるときは、わざと入れていないので空になる。
  それ以外でキーが無い imageRef は取得に失敗していて、理由は `meta.warnings` にある。

セクションの形は次のとおり。

```
{ "id", "name", "dir", "x", "y", "absoluteX", "absoluteY", "width", "height",
  "frames": [ <画面フレーム> ], "sections": [ <ネストしたセクション> ],
  "sectionJson": "<dir>/_section.json" }
```

- `dir`: ZIP 内のディレクトリ (ZIP のルートからのパス)。
- `sectionJson`: `_section.json` のパス。`_section.json` が無いセクションではキーごと無い。

画面フレームの形は次のとおり。

```
{ "id", "name", "type", "componentName", "componentSetName", "png", "json",
  "x", "y", "absoluteX", "absoluteY", "width", "height" }
```

- `type`: Figma のノード種別 (`FRAME`・`INSTANCE`・`COMPONENT`・`GROUP` など)。
- `componentName` / `componentSetName`: コンポーネントの名前とコンポーネントセットの名前。
  `INSTANCE` では元のコンポーネントの名前が `componentName` に、それが属するセットの名前が `componentSetName` に入る。
  セットの中の `COMPONENT` (バリアントの定義) を直接選んだときは、`componentSetName` だけが入る。
  配置した画面か定義かは `type` で見分ける。
  バリアントの `componentName` は `Property 1=Default` のような形なので、画面を名前で拾うときは `componentSetName` を見る。
  画面フレームの json の `node` にある同名のキーと同じ値で、そちらに無いときはここにも無い。
- `png` / `json`: ZIP 内のパス。
- スクリーンショットに失敗したフレームには `png` キーが無い。
  理由は `meta.warnings` にある。
- `meta.images` が `none` なら `png` キーが、`only` なら `json` キーが、どのフレームにも無い。

## 画面フレームの json

```
{
  "schemaVersion": "dump-v3",
  "section": { "id", "name", "dir" } | null,
  "absoluteX", "absoluteY",
  "node": <ノード>
}
```

- `section`: そのフレームを置いたセクションのディレクトリ。
  ZIP 直下のフレームでは、Figma 上でセクションの中にあっても `null`。
- `node`: 画面フレーム自身とその子孫 (下の「ノードの読み方」)。
  `node.x` / `node.y` は親 (上の「座標」の意味。GROUP は親にならない) に対する相対座標。

## _section.json

```
{
  "schemaVersion": "dump-v3",
  "section": { "id", "name", "dir", "x", "y", "absoluteX", "absoluteY", "width", "height" },
  "nodes": [ <ノード>, ... ]
}
```

- `nodes`: セクション直下の、画面フレームでもセクションでもない子。document 順に並ぶ。
  各ノードの `x` / `y` はセクションに対する相対座標。

## ノードの読み方

画面フレームの json の `node` と、`_section.json` の `nodes[]` は同じ形のノード。
子は `children[]` に入れ子で入る。

- デフォルト値と非表示ノードは出力されない。キーが無ければデフォルト値だと読む。
- `id` / `name` / `type` は必ずある。`type` は Figma のノード種別 (`FRAME`・`TEXT`・`INSTANCE` など)。
- `visible: false`: コンポーネントのプロパティで出し入れする子が、いま非表示であること。
  どのプロパティで出し入れするかは `propertyRefs.visible` にある。
  プロパティと結び付いていない非表示の子は出ない。
- `width` / `height`: サイズ。`minWidth` / `maxWidth` / `minHeight` / `maxHeight`: auto layout の最小・最大の大きさ。
- `layoutMode` / `padding: [上,右,下,左]` / `itemSpacing` / `primaryAxisAlignItems` / `counterAxisAlignItems` / `layoutSizingHorizontal` / `layoutSizingVertical`: auto layout。
  折り返すときは `layoutWrap: "WRAP"` と `counterAxisSpacing` / `counterAxisAlignContent`。
  `strokesIncludedInLayout: true` は、枠線の太さをレイアウトの大きさに含める。
- `x` / `y` が付くかどうかは、`children[]` で直近の親 (GROUP を含む) が auto layout かで決まる。
  付くのは次のどれか。
  それ以外は auto layout が座標を決めるので出ない。
  - 画面フレームの json の `node` と、`_section.json` の `nodes[]` の各要素
  - 直近の親が auto layout でない子 (GROUP の子はこれに当たる)
  - `layoutPositioning: "ABSOLUTE"` の子
- `x` / `y` の値の基準は、付き方とは別に決まる。
  どの場合も「座標」の節でいう親 (GROUP と BOOLEAN_OPERATION を飛ばした外側の container) に対する相対座標。
  GROUP の子の `x` / `y` に GROUP の `x` / `y` を足さない。
- `constraints: { horizontal, vertical }`: `x` / `y` が付くノードの、親の大きさが変わったときの追従 (`MIN`・`MAX`・`CENTER`・`STRETCH`・`SCALE`)。
  既定の `MIN` / `MIN` (左上に固定) のときは出ない。
- 色は `#rrggbb` に正規化済み。透明度は `opacity` / `alpha`。
- `strokes` / `strokeWeight` / `strokeAlign`: 枠線。辺ごとに太さが違うときは `strokeWeight` の代わりに `strokeWeights: [上,右,下,左]`。
- `clipsContent: true`: はみ出した子を枠で切る。`overflowDirection`: スクロールする向き (`HORIZONTAL`・`VERTICAL`・`BOTH`)。
- `blendMode` (通常以外の合成)・`isMask: true` (マスク)・`booleanOperation` (BOOLEAN_OPERATION の種類)。
- `componentName` / `componentSetName` / `props`: インスタンスの由来と variant。
  props のキーは Figma 内部キーの `#` 以降を取り除いた表示名 (`Label#12:34` → `Label`)。
  INSTANCE_SWAP の props の値は、差し替え先のコンポーネントの id。
- `propertyRefs`: そのノードがコンポーネントのどのプロパティと結び付いているか。キーは結び付いた中身で、値はプロパティの表示名。
  - `visible`: このプロパティ (BOOLEAN) で表示を出し入れする。
  - `characters`: このプロパティ (TEXT) の値がテキストの中身になる。
  - `mainComponent`: このプロパティ (INSTANCE_SWAP) でインスタンスの中身を差し替える。
- `propertyDefinitions`: コンポーネントのプロパティの定義。表示名 → `{ type, default, options, description }`。
  `type` は `BOOLEAN`・`TEXT`・`INSTANCE_SWAP`・`VARIANT`。`options` は VARIANT の選択肢。
  INSTANCE_SWAP の `default` は `{ id, name }` (既定のコンポーネント)。
  付くのは `COMPONENT_SET`、セットに属さない `COMPONENT`、直接書き出したバリアント (`COMPONENT`。セットの定義を写す) の 3 つ。
  セットの中のバリアントには付かない (セット側を見る)。
  直接書き出したバリアントでも `default` はセットの既定値で、そのバリアント自身の値は `props` にある。
  コンポーネントを置いた側のファイルで書き出した INSTANCE には付かない (定義はコンポーネントのあるファイルで書き出す)。
- `description`: コンポーネント (`COMPONENT` / `COMPONENT_SET`) の説明。
- `variables`: ノードに束縛された Figma Variables。束縛した項目 → `{ name, value }`。
  `value` はそのノードで効いているモードでの値 (色は `#rrggbb`、半透明は `#rrggbbaa`)。
  どのモードかは、書き出したノード (画面フレームの json の `node`・`_section.json` の `nodes[]`) の `resolvedVariableModes` を起点に、そのノードまでの途中の `variableModes` で上書きしたもの (近い祖先ほど優先)。
  `fills` / `strokes` / `effects` は、出力の `fills` / `strokes` / `effects` と同じ並びの配列で、束縛の無い要素は `null`。
  グラデーションの paint は `{ stops: [...] }` (止まり点ごと)、effect は束縛した項目 (`color`・`radius` など) ごと。
  `componentProperties` は、コンポーネントのプロパティの表示名 → `{ name, value }`。
  テキストの書式 (`fontSize`・`fontFamily` など) は文字の範囲ごとの配列で、どの文字の範囲かは `textSegments[].variables` にある。
  角丸は四隅ごと (`topLeftRadius` など) に入る。値を解決できなかった変数は `name` だけ。
  ほかのモードの値は `variables.json` を `name` で引く。
- `variableModes`: ノードに明示した Variables のモード。コレクション名 → モード名。
- `resolvedVariableModes`: 書き出したノードで効いているモード。コレクション名 → モード名。
  書き出しの範囲の外の祖先が明示したモードも含む。付くのは書き出したノードだけ。
- `styles`: 名前付きスタイルの名前。`fill`・`stroke`・`text`・`effect`・`grid` → スタイル名。
  中身は `styles.json` を名前で引く。テキストの一部ずつ違うスタイルは `"mixed"` で、中身は `textSegments[]` にある。
- テキストは `characters` と書式 (`fontFamily`・`fontStyle`・`fontSize`・`fontWeight`・`lineHeight`・`letterSpacing` など)。
  `paragraphSpacing` / `paragraphIndent`: 段落の間と字下げ。
  `textTruncation: "ENDING"` と `maxLines`: 行数を超えたら末尾を省略する。
  `hyperlink: { type, value }`: リンク (`URL` なら URL、`NODE` ならノードの id)。
- 書式が部分ごとに違うテキストは `textSegments[]` に展開される。
  各要素は `text` と、その部分の書式・`fills`・`textStyle` / `fillStyle` (スタイル名)・`hyperlink`・`variables` (その部分に束縛した変数。塗りの色は `fills` に paint の並びで入る)。
  文字の範囲ごとに違う変数 (塗りの色を含む) を束縛したテキストも、書式の値が同じでも展開される。
  塗りが範囲ごとに違うテキストでは、ノードの `variables` に `fills` は無く、範囲ごとの `textSegments[].variables.fills` にある。
- `fills[].imageRef`: image fill の元画像。`index.json` の `assets[imageRef]` が ZIP 内のファイルのパス。
  キーが無い理由は、「index.json」の `assets` を見る。
- `svg`: ベクターだけでできたノード (アイコンなど) の SVG ファイルの ZIP 内パス。
  付くのは、子孫が図形だけ (テキストも画像も無い) で線を描く図形を含む部分木の、いちばん上のノードだけ。
  その子孫には付かない。長方形と楕円だけの枠には付かない。
  塗り・枠線・影を持つ枠は、中にアイコン (INSTANCE や枠) を置いたもの (アイコンボタンなど) なら中のアイコンに付き、中身が図形だけ (バッジなど) なら枠に付く。
  非表示のノード (自身か祖先が `visible: false`) は Figma が書き出せないので、INSTANCE は元のコンポーネントの SVG を指す (ファイル名は元のコンポーネントの id)。
  インスタンスで上書きした色や大きさはこの SVG に入らないので、json の `width` / `height` と子の `strokes` / `fills` を使う。
  INSTANCE 以外の非表示の図形には付かず、`meta.warnings` に残る。
  書き出しに失敗したノードにはキーが無い (理由は `meta.warnings`)。
- `annotations[]`: Dev Mode の注記。`label` (本文) と `properties` (注記に添えたプロパティの種類)。
- `extractionError`: そのノードの情報を一部読めなかった理由。構造の出力は続いている。

## variables.json

```
{
  "collections": [
    { "id", "name", "remote", "modes": ["Light", "Dark"], "defaultMode": "Light",
      "variables": [ { "id", "name", "type", "values": { "<モード名>": <値> }, "description", "scopes", "codeSyntax" } ] }
  ]
}
```

- ファイルのコレクションの全変数と、ノードやスタイルが使っていたライブラリ (`remote: true`) の変数が入る。
  `alias` の参照先も辿って入れるので、名前で引けば値まで辿れる。引けなかった変数は `meta.warnings` に残る。
  ファイルのコレクションには `remote` のキーが無い。
  ライブラリのコレクションには、使われていた変数とその参照先だけが入る。
- `type`: `COLOR`・`FLOAT`・`STRING`・`BOOLEAN`。
- `values`: モード名 → 値。色は `#rrggbb` (半透明は `#rrggbbaa`)。
  別の変数を参照する値は `{ "alias": "<変数名>" }`。参照先の名前で引き直す。
  参照先は別のコレクションのことがあり、そのコレクションのモードが 1 つならその値、複数ならそのノードで効いているそのコレクションのモード (「ノードの読み方」の `variables` のとおり、`resolvedVariableModes` を途中の `variableModes` で上書きしたもの。どちらにも無ければ `defaultMode`) の値を読む。
- `scopes` / `codeSyntax`: Figma で設定した適用範囲とコードでの名前。設定が無ければキーが無い。

## styles.json

```
{ "styles": [ { "id", "name", "type", "remote", "description", ... } ] }
```

- ファイルの名前付きスタイルと、ノードが使っていたライブラリのスタイル (`remote: true`。ファイルのスタイルにはキーが無い)。
- `type` ごとの中身は、ノードと同じ書き方。
  - `PAINT`: `paints` (ノードの `fills` と同じ形)。
  - `TEXT`: `fontFamily`・`fontStyle`・`fontSize`・`lineHeight`・`letterSpacing` など。
  - `EFFECT`: `effects`。
  - `GRID`: `layoutGrids`。
- `variables`: スタイルに束縛された変数の名前 (`{ name }`)。スタイルはノードではないので値は無い。値は `variables.json` を名前で引く。

## 実装に使うときのヒント

- `props` と `componentName` を、実装側のコンポーネントとの対応表として先に作ると安定する。
- スクリーンショットは見た目の確認用。寸法・色・余白は json の値を使う。
