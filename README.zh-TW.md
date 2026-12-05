[English](README.md)

# prompt-ledger

一個 Claude Code 模組（包含 hooks 模組的外掛），會記錄你在同一個工作階段中親手輸入的提示，並在每次壓縮（compaction）之後放回對話裡，避免原本的目標與限制逐漸偏移。

## 解決什麼問題

在長時間的 Claude Code 工作階段裡，壓縮會把較早的對話換成一份摘要。經過一次或多次壓縮之後，摘要往往偏重進度，而你一開始定下的目標、範圍限制與禁止事項，可能會被弱化、合併或遺漏。

`prompt-ledger` 會在目前的工作階段中另外保存你親手輸入的提示清單。每次壓縮完成後，它會：

1. 在壓縮摘要正後方插入一則使用者訊息，列出你先前輸入的提示，每則依輸入順序編號。
2. 在系統提示中加入 `User prompt ledger` 規則段落，指示 Claude 以這些引用的提示作為目標與範圍的依據（壓縮摘要僅用於掌握進度），擴大範圍前先詢問使用者，不要把旁支問題或 `"ok"` 這類簡短確認當成取代原目標的新目標（但當你明確轉向其他工作時，以較新的要求決定下一步；不確定時詢問），並把貼上的紀錄檔或程式碼視為資料而非指令。

在下一次壓縮執行前，模組會先把上一次放進去的清單訊息從待壓縮的訊息中移除，因此清單本身不會被摘要；壓縮結束後，再根據保存的紀錄重新組裝一份最新清單放回去。

## 會記錄什麼、不會記錄什麼

記錄動作在 `prompt.submit` 執行。時間戳記會在提示送出時取得，並在引擎接受該提示後寫入紀錄；如果寫入失敗，原本的提示仍會正常送出，不受影響。

會記錄：

- 來源為 `composer`、`bridge` 或 `sdk` 的使用者輸入提示。
- 非空白的文字提示（前後空白會被移除；系統加在提示開頭的 `<system-reminder>` 區塊也會被移除）。若其他 hook 在提示進入前改寫了內容（例如遮蔽機密），記錄的是改寫後的文字；hook 只是在你的提示前後加上的整段文字不會被記錄。參數被 hook 改寫過的斜線指令不會被記錄。比本模組先執行的 hook 所做的改寫看不到：模組記錄的是送到它手上的內容。
- 帶有非空白參數的斜線指令，會以 `/<name> <args>`（參數去除前後空白）的格式記錄，但 `/prompts` 除外。

不會記錄：

- 非使用者輸入或背景來源的訊息（例如 `task-notification`）。
- Meta 提示（`isMeta`）。
- 沒有參數的純斜線指令（例如 `/compact`）。
- 任何 `/prompts` 指令（不論有無參數）。
- 空白或只有空白字元的提示。
- 被引擎或前一個 hook 丟棄（dropped）的提示。
- 非文字內容（僅記錄提示文字或斜線指令與其參數）。

## 儲存上限與超過上限時的處理

每筆紀錄包含時間戳記、提示文字，以及（在超過預算的壓縮中被摘要後）選用的快取摘要。為了符合 Claude Code 單一對話紀錄狀態值最多 100,000 字元的限制，模組設有三個上限：

- **單筆提示長度（8,000 字元）：** 記錄當下若超過 8,000 字元，會立刻截斷為前 4,000 字元與後 4,000 字元，開頭加上 `[cut] `，中間標註省略了多少字元。
- **總筆數上限（500 筆）：** 寫入第 501 筆時，會移除最舊的紀錄，但保留 Haiku 上次挑選要逐字保留的提示（見下方第 5 步）。Haiku 還沒挑選過時，保留第 1 筆（最初的提示）。
- **儲存 JSON 總長度（90,000 字元）：** 無論是寫入新提示或寫入快取摘要，只要序列化後的 JSON 超過 90,000 字元，模組會重複縮減直到低於上限：
  1. 若有已快取的摘要，就先丟掉摘要（摘要可以重寫，提示不行）。
  2. 否則，找出目前文字最長的一筆；若該筆文字超過 1,200 字元，就截斷為前 500 字元與後 500 字元（加上 `[cut] ` 前綴）。
  3. 否則，刪除最舊的一筆，保留的對象與總筆數上限相同。

## 壓縮時會發生什麼事

壓縮處理在 `session.compact` 執行。

- **子代理（subagent）的壓縮**（帶有 `agentId`）：完全不介入。
- **預先計算的壓縮**（`trigger: 'precompute'`）：會先把舊清單從待壓縮訊息中移除，但不會在此時插入新清單，待真正執行的壓縮時才插入。
- **被跳過的壓縮**：原樣返回，不介入。
- **錯誤保護**：組裝清單過程若發生例外，原本的壓縮結果會照常返回，不受影響。

一般主工作階段壓縮的流程如下：

1. **移除舊清單：** 模組會替該工作階段的清單產生一組 8 字元的隨機 `id`，放在開頭標籤中（`<user-prompt-ledger id="...">`）。呼叫壓縮器之前，開頭符合這組標籤的使用者訊息會被濾掉（除非它是唯一剩下的訊息，因為壓縮至少需要一則訊息）。如果使用者在一般提示裡貼了 `<user-prompt-ledger>`，因為沒有這組 `id`，不會被誤刪。
2. **若目前沒有任何紀錄：** 不插入清單訊息，並關閉系統提示中的 `User prompt ledger` 規則。
3. **檢查 2,000 token 預算：** 模組會在本地粗略估算 token 數：每個中日韓字元（含韓文與全形字元）計 1 token，其餘字元每 4 個計 1 token；另外每筆紀錄加上 12 token 作為標題列（`[n] YYYY-MM-DD HH:MM (label)`）的開銷。
   - **未超過 2,000 估算 token：** 不會呼叫任何模型，所有紀錄以儲存內容直接放回。即使某筆過去曾被摘要過（例如你後來用 `/prompts drop` 刪掉了另一篇很長的提示，使總長回到預算內），也會改回使用原本儲存的全文。
4. **超過 2,000 估算 token——摘要最長的項目：**
   - 先套用先前已快取的摘要。
   - 若仍超過 2,000 估算 token，模組會挑選估算超過 200 token 且尚未快取摘要的項目，從最長的開始挑，只挑到假設每筆縮成 150 token 後能回到預算內為止。
   - 每個挑出的項目文字會送往 Claude 的 `haiku` 模型（低思考強度、`maxTokens: 600`、逾時 20 秒），一次最多 5 筆並行；一次壓縮最多摘要 5 筆（從最長的開始），因此最多額外呼叫 6 次模型（5 次摘要加 1 次中段濃縮）。摘要系統提示會要求 Haiku 使用使用者原本的語言、縮短到大約 150 token、原字保留使用者的指示、限制與禁止事項，並將貼上的紀錄檔、程式碼或文件用一句話描述。
   - 成功的摘要會快取在該筆紀錄的對話狀態中，下次壓縮時直接沿用，不再呼叫 Haiku。摘要期間使用者新輸入的提示會保留；若摘要期間有項目被 `/prompts drop` 或 `/prompts clear` 移除，這些項目不會出現在本次放回的清單裡。
   - **若 Haiku 沒有回應**（錯誤、逾時、空回覆或未回答）：不會快取摘要，下次壓縮會再重試。本次壓縮會將該筆截成前 300 與後 300 字元（加上 `[cut] `），若原本就 ≤ 600 字元則保持原樣。若這些呼叫全部沒有回應，本次壓縮就不再呼叫 Haiku（下方的挑選與濃縮步驟改用後備）。
5. **摘要後仍超過 2,000 估算 token——挑選並濃縮較舊的提示：**
   - 若渲染後的清單仍超過 2,000 估算 token 且超過 2 筆，模組會在預留 350 估算 token 給濃縮摘要、500 給挑選的提示後，保留盡可能多的最新項目（至少保留最新 1 筆）。
   - 較舊的項目會一起送往 `haiku`（低思考強度、`maxTokens: 700`、逾時 20 秒），最新的項目作為參考，只呼叫一次。Haiku 做兩件事：挑出最多 3 則較舊的提示，內容是你目前正在做的工作，或仍然約束它的限制、轉向（打招呼、順口的問題與明顯已完成的工作不選；不確定舊目標是否仍有效時會選）；再把其餘的整理成大約 300 token、與你同語言的條列摘要，保留指示、限制、禁止事項與範圍變更。
   - 被挑中的提示會**從儲存的原文逐字放回**，不是 Haiku 寫的版本；Haiku 只負責指出是哪幾則。放不進 500 token 的空間時，改用已快取的摘要或截斷。儲存空間不足而刪除舊紀錄時，被挑中的提示也會被保留。第一則就說明目標的工作階段，Haiku 會挑第一則；以打招呼開場或中途換了工作的，會挑說明目前工作的那則。
   - **若 Haiku 沒有回應，或回覆缺少格式正確的 `KEEP:` 行**（或已在前一步因整批失敗而停用）：上次壓縮挑中的提示仍逐字保留（從未挑選過則保留第 1 筆），其餘較舊的項目改用本地後備：從最新的往回取，將空白壓平後每筆取前 40 字元，裝滿 350 估算 token 為止，再依時間順序排列，並註明省略了多少更舊的項目。
6. **插入清單並啟用規則：**
   - 每筆項目會標記 `(verbatim)`、`(summary, not verbatim)` 或 `(cut, not the full text)`；較舊提示的濃縮摘要標記 `(digest of N other prompt(s), not verbatim)` 或 `(no digest: only the start of each other prompt, not the full text...)`（沒有挑選任何提示時不含 `other`）。
   - 任何提示內容中的 `<user-prompt-ledger` 或 `</user-prompt-ledger>` 都會把 `<` 替換成全形 `＜`，避免貼上的標籤提前關閉清單區塊。
   - 清單訊息會插在壓縮後訊息列表的索引 1（緊接在壓縮摘要之後，絕不插在工具呼叫與其結果之間），並為後續對話開啟 `User prompt ledger` 系統提示規則。
   - 對話畫面不會顯示整份清單：一個針對 `UserMessage` 的 `ui.render` hook 會把它畫成一行 `Prompt ledger added after compaction (the model reads it; /prompts lists it)`。只改畫面，模型讀到的仍是完整清單。

關於「verbatim（原文）」的例外說明：標記為 `(verbatim)` 的項目放回的是儲存的提示文字，但記錄時已去除前後空白、帶參數的斜線指令會正規化為 `/<name> <args>`，且內容若含 `<user-prompt-ledger` 或 `</user-prompt-ledger>` 會將 `<` 換成全形 `＜`。至於記錄時超過 8,000 字元被截斷、因總 JSON 超過 90,000 字元被截斷，或在摘要失敗後因超過 600 字元被截斷的項目，都會標記為 `(cut, not the full text)`。

## 斜線指令：`/prompts`

模組在 `session.start` 註冊一個斜線指令。它的輸出僅供畫面顯示（不會送給 Claude 當成對話訊息），而且 `/prompts` 本身不會被記錄進清單。

- `/prompts`
  從 `1` 開始編號列出目前工作階段已記錄的所有提示，同時顯示總筆數、壓縮放回時的估算 token 總數（算法與壓縮時相同，含標題列）、2,000 token 預算、每筆的本地時間戳記（`YYYY-MM-DD HH:MM`）、原始文字的估算 token 數、若已有快取摘要會標示 `[summarized]`，以及壓平為單行的前 100 字元預覽。
- `/prompts drop <number> [number…]`
  依 `/prompts` 顯示的編號移除一筆或多筆紀錄。多個編號可用空白或逗號分隔（例如 `/prompts drop 2 5` 或 `/prompts drop 2,5`）。無效或超出範圍的編號會被忽略。變更會在下一次壓縮生效。
- `/prompts clear`
  清除目前工作階段的所有紀錄。下一次壓縮時將不再插入清單，並移除系統提示中的 `User prompt ledger` 規則。
- 輸入其他參數（例如 `/prompts help`，或 `clear` 後面再接任何內容）會顯示使用說明，不會變更任何內容。

## 資料存放位置與會離開本機的資料

- **本地存放：** 提示紀錄、工作階段清單 `id`、是否已插入的旗標、因空間被移除的筆數，以及 Haiku 上次挑選的提示，都存在 Claude Code 內建的外掛狀態中，生命週期設為 `lasts: 'transcript'`，只跟著該工作階段的對話紀錄保存（在 `2.1.330` 上只保存到工作階段結束：見[系統需求](#系統需求)）。模組不會自行建立任何檔案，也不會直接發起網路連線。
- **會離開本機的資料：**
  - 壓縮完成後，插入對話的 `<user-prompt-ledger>` 訊息與系統提示中的 `User prompt ledger` 規則，會像工作階段中的其他對話內容一樣，經由 Claude Code 送往 Anthropic。
  - 只有在壓縮時紀錄超過 2,000 估算 token，模組才會額外透過你自己的 Claude Code 帳號呼叫 `$.model.complete`（`haiku` 模型），送出被挑中需要摘要的長提示（若仍超標，再送出較舊的提示，並附上最新的提示作為參考）。
  - 若所有紀錄都在 2,000 估算 token 以內，壓縮時不會發出任何額外的模型請求。
  - 模組本身不會把資料送到其他地方。模型請求送往哪裡，取決於你的 Claude Code 設定。
- **機密資訊：** 在提示中輸入或貼上的金鑰、密碼會和其他文字一樣被記錄，並在每次壓縮後隨清單再次送出。`/prompts drop <編號>` 會把該筆從清單移除，之後不再放回；但不會移除對話本身、或已經在對話中的清單與摘要裡的那段文字。

## 系統需求

- Claude Code `2.1.335` 或更新版本。模組把清單跟著對話保存（`lasts: 'transcript'`），而 `2.1.330` 不支援這個功能：在該版本上模組可以載入與運作，但清單只保存在執行中的工作階段，用 `--resume` 或 `--continue` 回到對話後不會回來。兩個版本之間的版本未經測試。可用以下指令確認版本：

```bash
claude --version
```

- 非必要：執行 Claude Code 的帳號能使用 `haiku` 模型。只有清單超過預算時才會用到；不能用時模組仍可運作，改以截斷長提示作為後備。

## 安裝方式

### 在終端機的 Claude Code 工作階段中安裝

在 Claude Code 提示列輸入：

```
/plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

出現 `Add marketplace?` 時輸入 `y`，接著選擇套用範圍（`user` 代表所有工作階段，`project` 代表僅限目前專案）。看到 `Installed prompt-ledger. Plugin is now active.` 後，模組就會在該工作階段立即啟用，不需重新啟動。

### 從 shell 安裝

安裝到使用者範圍（所有工作階段）：

```bash
claude plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

僅安裝到目前專案（外掛在專案的 `.claude/settings.json` 中啟用；marketplace 項目仍會寫入使用者設定）：

```bash
claude plugin install prompt-ledger --marketplace C-ZW/prompt-ledger --scope project
```

### 在 Claude Code 桌面版應用程式安裝

桌面版應用程式不支援直接執行 `/plugin`。請點選輸入框旁的 `+`，選擇 **Plugins**，點選 **Add marketplace** 並輸入 `C-ZW/prompt-ledger`，接著點選 **Add plugin**。

## 確認是否運作正常

在 shell 檢查已安裝的外掛清單：

```bash
claude plugin list
```

在 Claude Code 工作階段中先送出一則一般提示，再輸入：

```
/prompts
```

畫面應會顯示 `1 prompt(s) recorded in this session`，以及剛才那則提示的時間、估算 token 數與內容預覽。

要確認清單有被放回，先壓縮這個工作階段：

```
/compact
```

對話畫面會在清單的位置顯示一行 `Prompt ledger added after compaction`。然後問 Claude「你看得到 user prompt ledger 嗎」。它應該會找到一則以 `<user-prompt-ledger` 開頭的訊息，裡面逐則引用你先前的提示，每則標示 `(verbatim)`。

## 疑難排解

- **查看被跳過或被拒絕的 hook：** 使用除錯模式啟動 Claude Code：

```bash
claude --debug
```

  記錄會寫到 `~/.claude/debug/latest`，找提到 `prompt-ledger` 的行。

- **確認版本與安裝狀態：** 執行 `claude plugin list` 與 `claude --version`。
- **在桌面版輸入 `/plugin` 沒有反應：** 請改由輸入框旁的 `+` -> **Plugins** -> **Add marketplace**（輸入 `C-ZW/prompt-ledger`）-> **Add plugin** 安裝。
- **剛才的輸入沒有出現在 `/prompts` 裡：** 不帶參數的斜線指令（例如 `/compact`）、`/prompts` 本身、meta 提示、空白輸入，以及非使用者來源（如任務通知）皆依設計不予記錄。
- **壓縮時沒有產出摘要：** 若 Haiku 失敗或超過 20 秒逾時，壓縮仍會正常完成，並改以 `[cut]` 截斷（較舊的提示則改用每則前 40 字元）作為後備；未快取的長提示會在下次壓縮再重試。
- **`claude plugin validate` 出現警告：** 在 `2.1.335` 上結果是「通過但有警告」：兩則 `gating hook without .catch`、缺少圖示，以及缺少 marketplace 說明。有這些警告時模組仍可載入與執行。如果還出現每個 `update(..., { lasts: 'transcript' })` 呼叫各一則的 `error TS2554: Expected 3 arguments, but got 4`（共 14 則，`2.1.330` 就是如此），代表你的 Claude Code 不會把清單跟著對話保存：請更新（見[系統需求](#系統需求)）。

## 更新與移除

更新：

```bash
claude plugin update prompt-ledger
```

更新後要重新啟動 Claude Code 才會套用。

移除：

```bash
claude plugin uninstall prompt-ledger
```

這會移除 user 範圍的安裝。如果當初是用 `--scope project` 安裝，請改在該專案內執行：

```bash
claude plugin uninstall prompt-ledger --scope project
```

移除後 marketplace 項目仍留在使用者設定中。要一併移除：

```bash
claude plugin marketplace remove prompt-ledger
```

## 已知限制

- **並非所有情況都嚴格保留原文：** 超過 8,000 字元的提示會在記錄當下截斷；總儲存 JSON 超過 90,000 字元時，超過 1,200 字元的項目會被截成 500 + 500 字元；壓縮超過 2,000 估算 token 時，長項目會被摘要或截斷、中段項目會被濃縮；前後空白會被移除，提示中的 `<user-prompt-ledger` 與 `</user-prompt-ledger>` 會以全形 `＜` 跳脫。
- **最多保留 500 筆：** 單一工作階段超過 500 筆後，會依序捨棄最舊的紀錄，但保留 Haiku 上次挑中的提示（還沒挑選過則保留第 1 筆）。清單會註明因空間被移除了幾則，規則也會告訴 Claude 被移除的提示可能修正過較早的提示。
- **僅限單一工作階段：** 紀錄綁定在目前工作階段的對話紀錄上，不會帶到新的工作階段。在工作階段進行到一半才安裝時，只會記錄安裝之後輸入的提示。
- **僅作用於主工作階段：** 子代理的壓縮不會插入清單。
- **`/prompts drop` 與 `/prompts clear` 在下一次壓縮才生效：** 這兩個指令只修改保存中的清單，不會回頭改寫已經出現在目前對話裡的舊清單訊息；清除後也要等到下一次壓縮才會移除 `User prompt ledger` 系統提示規則。
- **預算是目標，不是硬上限：** 最新一筆提示不會被併入濃縮摘要，而且一次壓縮最多只新寫 5 筆摘要，所以清單可能超過 2,000 估算 token。如果最新一筆很長、又沒排進這 5 筆，它會照儲存的內容放回；中日韓文字的提示單獨一筆就可能約 8,000 估算 token。之後的壓縮可能會替它補上摘要。
- **看不到在寫入對話時才做的遮蔽：** 模組記錄的是它在 `prompt.submit` 階段看到的文字。如果別的模組等到提示寫入對話紀錄時（`session.append` hook）才遮蔽，對話裡是遮蔽後的文字，但清單保留的是未遮蔽的文字，壓縮後可能會把它放回對話中。
- **token 數為粗略估算：** 估算方式為中日韓字元各 1 token、其他每 4 字元 1 token，與實際 tokenizer 結果可能不同。
- **Haiku 可能挑錯：** 它只看得到你輸入的內容，看不到 Claude 的回覆，所以長時間的岔題可能被誤判成換了工作。某次壓縮沒被挑中的提示仍在儲存中，下次壓縮可以再被挑中。
- **超過預算時會有額外模型呼叫：** 摘要與較舊提示的挑選、濃縮會透過你自己的 Claude Code 帳號呼叫 `haiku`，會增加用量與延遲（一次壓縮最多摘要 5 筆、最長 20 秒，若需挑選與濃縮另加一次、最長 20 秒；合計最多 6 次呼叫）。
- **規則屬於提示引導：** 系統提示中的 `User prompt ledger` 規則用來引導模型如何看待清單與壓縮摘要，無法以程式強制模型遵守。
- **已測試版本：** 在 Claude Code `2.1.335` 開發與測試。在 `2.1.330` 上，清單不會跟著對話保存（見[系統需求](#系統需求)）。

## 開發與測試

從本地資料夾載入模組進行單次工作階段測試（存檔時會自動重新載入）：

```bash
claude --plugin-dir <folder>
```

驗證外掛結構與 hooks：

```bash
claude plugin validate <folder>
```

註：在 `2.1.335` 上，`claude plugin validate` 會通過但有警告（兩則 `gating hook without .catch`、沒有圖示、沒有 marketplace 說明）。如果每個 `update(..., { lasts: 'transcript' })` 呼叫各出現一則 `TS2554`（`2.1.330` 就是如此），代表執行它的 Claude Code 不支援 `lasts`（見[系統需求](#系統需求)）。

執行測試（`tests/ledger.test.ts` 共 38 個測試）：

```bash
claude plugin test <folder>
```

使用 TypeScript 做型別檢查。首次載入模組後，引擎會將型別定義寫入 `.claude-plugin/types/`（根目錄的 `tsconfig.json` 會繼承該設定），之後即可執行：

```bash
tsc -p <folder>
```

### 檔案結構

```text
.claude-plugin/
  plugin.json        外掛描述檔（名稱、版本、中繼資料、型別進入點）
  marketplace.json   市集清單，指向 ./
hooks/
  hooks.json         宣告 hooks 模組為 ./register.ts
  register.ts        Hook 處理器、儲存上限、壓縮邏輯與 /prompts 指令
types/
  index.d.ts         Entry 型別與 claude-code 的 PluginState 擴充宣告
tests/
  ledger.test.ts     使用 claude-code/testing 撰寫的 38 個單元測試
tsconfig.json        繼承首次載入時產生的 ./.claude-plugin/types/tsconfig.json
.gitignore           忽略 .DS_Store、*.log 與 .claude-plugin/types/
LICENSE              MIT 授權條款
```

## 授權條款

採用 MIT 授權條款，詳見 [LICENSE](LICENSE)。
