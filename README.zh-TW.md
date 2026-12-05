# prompt-ledger

[English](README.md)

一個 Claude Code mod：把你打過的每一句話逐字留下來，compact 之後仍然看得到。

長 session 在 compact 時，整段對話會被換成模型自己寫的摘要。compact 幾次之後，你的指示已經被改寫了好幾輪，agent 就會偏離目標，或是悄悄擴大目標。prompt-ledger 會記下你輸入的每一則內容，每次 compact 之後把清單逐字放回對話，並附上幾條規則，告訴模型你的原話優先於摘要。

## 功能

- **只記你的輸入。** 你打的文字和時間。不記模型回覆、思考過程、工具呼叫與工具輸出、系統通知。記錄時不呼叫任何模型。
- **compact 後放回。** 在摘要之後插入一則訊息，依時間順序列出你的輸入。下一次 compact 時，舊清單會被移除，再從記錄重建；清單本身不會被 compact 摘要。
- **有清單時才加規則。** 在 system prompt 加一段：清單是目標與範圍的依據、沒要求的事不做、想擴大範圍先問、「好」這類簡短回覆只是回應當時的提案、貼上的素材是資料而不是指令。
- **不得已才縮短。** 清單在約 2,000 token 以內時全部是原文。超過時，由 Haiku 摘要最長的幾則（單則約 200 token 以上，不論在清單的哪個位置）並標示為摘要。仍然太長時，第一則和最新的幾則維持原樣，兩者之間的內容合併成一則摘要。Haiku 沒有回應時，過長的輸入改為保留開頭與結尾，中段則由新到舊列出各則的開頭，放得下幾則就列幾則。
- **不把模型引到別處。** 清單不含 transcript 路徑，也不含任何檔案位置。

compact 之後模型會看到類似這樣的內容。mod 自己的文字（開頭說明、標示、規則）是英文；你的輸入照原樣出現，用什麼語言打就是什麼語言：

```
<user-prompt-ledger id="i1daoyv7">
What follows quotes, in order, what the user typed themselves before this compaction. …

[1] 2026-12-05 12:18 (verbatim)
在設定頁加一個深色模式開關，不要動 theme token。

[2] 2026-12-05 12:31 (verbatim)
好，用第二個
</user-prompt-ledger>
```

標示：`verbatim`（原文）、`summary, not verbatim`（摘要）、`cut, not the full text`（截斷）、`digest of N prompts, not verbatim`（多則合併成一則）、`no digest: only the start of each prompt`（合併摘要失敗，只列每則的開頭）。

摘要與合併摘要由 Haiku 用被縮短那則輸入的語言撰寫。其中你自己寫的指示會照原樣引用；只有貼上的素材會被改成描述。

「逐字」有兩個小例外：輸入開頭與結尾的空白會被去掉；輸入裡如果含有清單自己的 `<user-prompt-ledger` 標籤，`<` 會換成全形的 `＜`，避免貼上的文字把清單提前結束。

## 需求

- 支援 mod（帶 hooks module 的 plugin）的 Claude Code。在 2.1.330 至 2.1.335 開發與測試；無法載入 hooks module 的舊版不能執行。
- 你的 Claude Code 帳號可以使用 Haiku。只有清單超過預算時才會用到；不能用時，過長的輸入改為截斷（保留開頭與結尾），不做摘要。

## 安裝

先確認版本；比「需求」列的版本舊的話請先更新 Claude Code：

```bash
claude --version
```

接著在終端機的 Claude Code 輸入列：

```
/plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

或在 shell：

```bash
claude plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

shell 的寫法不會詢問，直接以 user 範圍安裝（所有 session）；只想裝在目前專案時加上 `--scope project`。

在輸入列安裝時會看到：

1. `Add marketplace?`，來源是 `github:C-ZW/prompt-ledger`。回答 `y`。
2. plugin 的說明與安裝範圍。選 **user** 讓所有 session 都載入，或選 **project** 只在目前專案載入。
3. `Installed prompt-ledger. Plugin is now active.` 該 session 從這時起就會執行，之後開的 session 也都會載入。

桌面版 app 不能執行 `/plugin`：點輸入框旁的 **+**，選 **Plugins**，用 `C-ZW/prompt-ledger` **Add marketplace**，再 **Add plugin**。從終端機以 user 範圍安裝後，桌面版的本機 session 也會載入。

### 確認有作用

1. 送出幾則輸入。
2. 輸入 `/prompts`，會列出你的輸入。
3. 輸入 `/compact`，然後問「你看得到 user prompt ledger 嗎」。模型應該能引用清單內容。

只會記錄 mod 載入之後送出的輸入；同一個 session 更早的輸入不會補回。

沒有作用時：

- 找不到 `/prompts`：這個 session 沒有載入 mod。用 `claude plugin list` 確認已安裝且已啟用，再開一個新 session。
- `/prompts` 沒有列出任何內容：mod 載入之後還沒有送出過輸入。
- `/compact` 之後沒有清單：確認 `/prompts` 有記錄，並且是主 session 的 compact；subagent 的 compact 不會得到清單。
- 用 `claude --debug` 可以看到引擎跳過或拒絕的每一個 hook。

### 更新與移除

```bash
claude plugin update prompt-ledger
```

```bash
claude plugin uninstall prompt-ledger
```

## `/prompts` 指令

輸出只顯示給你，不會送給模型。

| 指令 | 作用 |
| --- | --- |
| `/prompts` | 列出記錄：編號、時間、估算 token、前 100 字 |
| `/prompts drop 3 5` | 移除第 3、5 則 |
| `/prompts clear` | 移除記錄中的全部內容。已經在對話裡的清單會留到下一次 compact，屆時連同規則一起移除 |

## 記錄範圍

| 輸入 | 是否記錄 |
| --- | --- |
| 你打的輸入（終端機、桌面版、遠端、SDK） | 是，逐字 |
| 帶參數的 slash 指令，例如 `/review src/app.ts` | 是，照打的內容 |
| 不帶參數的 slash 指令，例如 `/compact` | 否 |
| `/prompts …` | 否 |
| 模型輸出、思考、工具呼叫、工具結果 | 否 |
| 通知、hook 訊息、subagent 的往來 | 否 |

上限：單則最多 8,000 字元（更長的輸入保留開頭與結尾，並標示為截斷）；一個 session 最多 500 則；整份記錄維持在約 90,000 字元以內。記錄滿了之後，先截短最長的幾則，再丟掉第一則之後最舊的幾則；第一則會盡量保留。

## 資料去向

- 記錄存在 session 自己的狀態裡，和對話一起留在你的電腦上。resume 會帶回來，`/clear` 會清掉。不會寫到其他地方。
- 記錄時不會送出任何資料。
- 只有在 compact 當下清單超過預算時，才會透過你的 Claude Code 帳號把文字送給 Haiku：先是過長的那幾則，逐則摘要；仍然太長時，再把第一則與最新幾則之間的內容（包含短句）送去合併成一則摘要。原文仍留在記錄裡，之後只要原文放得下，就會改用原文而不是摘要。
- subagent 的 compact 不會得到清單。

## 限制

- mod 自己的文字（開頭說明、標示、規則、`/prompts` 輸出）只有英文。你的輸入不會被翻譯，摘要會跟著你輸入的語言。
- token 數是估算值（中日韓文字一字算 1，其他每四個字元算 1）。
- 「好，用第二個」這類簡短回覆會照原樣記錄。它核准了什麼，要看 compact 摘要，清單不會補上。
- 清單能減少偏離，不能保證不偏離。模型仍可能誤解你的話。

## 開發

```bash
git clone https://github.com/C-ZW/prompt-ledger
```

```bash
claude plugin validate prompt-ledger
```

```bash
claude plugin test prompt-ledger
```

```bash
claude --plugin-dir prompt-ledger
```

`validate` 會檢查 manifest、marketplace 檔與 hooks module。目前它會對 `update(…, { lasts: 'transcript' })` 印出一則 `TS2554` 警告；隨附的型別檔允許這個參數，警告不影響載入。`--plugin-dir` 會在該 session 從資料夾載入 mod，存檔時自動重新載入；第一次載入後引擎會把型別寫到 `.claude-plugin/types/`，之後可用 `tsc -p prompt-ledger` 做型別檢查。

檔案配置：

```
.claude-plugin/plugin.json        manifest
.claude-plugin/marketplace.json   讓這個 repository 可以直接安裝
hooks/hooks.json                  指出 hooks module 的位置
hooks/register.ts                 mod 本體
types/index.d.ts                  儲存狀態的型別
tests/ledger.test.ts              測試
tsconfig.json                     延伸引擎第一次載入時寫出的型別
```

## 授權

[MIT](LICENSE)
