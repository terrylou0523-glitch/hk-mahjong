# AntiGravity 交接指引：港式麻雀計數機部署與多人同步

你可以直接將以下內容（連同本資料夾）交俾 AntiGravity 執行。

---

## 直接複製俾 AntiGravity 嘅指令

```
請幫我處理呢個資料夾入面嘅「港式麻雀計數機」靜態網頁專案，完成兩件事：
1. 將 `index.html` 接駁免費層 Firebase Firestore 實現「4 部手機跨裝置即時同步，但資料庫層面鎖死只有開房人改到」，並使用本資料夾嘅 `firestore.rules` 設定權限。
2. 建立一個新嘅 Public GitHub Repository（例如 `hk-mahjong`），推送所有檔案上去並開啟 GitHub Pages（`main` branch, `/ (root)`），最後俾返我公開網址。

重要注意事項：
- `index.html` 入面已經內嵌咗 36 個動漫角色頭像同 10 張動漫背景嘅 base64 Data URI（`const ASSETS = ...`），檔案較大（約 1.5MB），修改時**切勿截斷、刪除或改寫 `ASSETS` 呢段資料**。
- 必須保留現有 UI 設計（Liquid Glass 液態玻璃風格、無頂部房間編碼 badge、動漫背景可由觀戰者各自獨立本機切換，唔好同步覆蓋對方嘅 `themeId` / `bgDim`）。
- 觀戰唯讀模式（Viewer）一定要繼續睇到「數據統計」所有圖表（Chart.js 走勢圖、番數分佈圖、雀技數據表、提款機矩陣）。
```

---

## 專案現況摘要

| 項目 | 規格 |
| :--- | :--- |
| 計錢規則 | 港式半辣上，**3 番起 ($8)**、**10 番封頂 ($128)** |
| 出銃計法 | **出銃全包**（出銃者付全額） |
| 自摸計法 | 三家各付一半（合共 1.5 倍）；支援勾選**包自摸** |
| 特殊紀錄 | 支援**詐糊罰款**、手動/自動過莊、連莊計算、一鍵 Undo、刪除單鋪 |
| 找數功能 | 最少轉帳次數演算法 + 一鍵複製 WhatsApp 戰報 |
| 視覺與素材 | Liquid Glass 質感、36 個日本動漫頭像、10 款日本動漫 UI 主題背景（全部已 base64 內嵌於 `index.html`） |
| 權限要求 | 只有開房房主（本機 `localStorage` 持有 `hostKey`）可以入數/改名/換角色/刪鋪；朋友打開 `?room=XXXX` 自動進入唯讀觀戰模式，但可自由睇數據統計及切換自己嘅背景 |

## Firebase Firestore 整合細節（給 AntiGravity 參考）

1. **房間 URL 規則**：
   - 無 `?room=` 參數：開新房，隨機產生 `roomCode`（如 `MJ-XXXX`）與私密 `hostKey`（至少 16 字元隨機字串），將 `hostKey` 存喺房主手機 `localStorage.setItem('hostKey_' + roomCode, hostKey)`。
   - 有 `?room=MJ-XXXX` 參數：檢查本機 `localStorage` 有無對應嘅 `hostKey_<roomCode>`。如果有就自動進入 `host` 模式；冇就強制進入 `viewer` 唯讀模式。
2. **即時同步範圍**：
   - 使用 Firestore `onSnapshot(doc(db, 'rooms', roomCode), ...)` 訂閱房間狀態。
   - **同步到 Firestore 嘅欄位**：`roomCode`, `hostKey`, `players`, `dealerIndex`, `windIndex`, `roundInWind`, `dealerStreak`, `rounds`, `updatedAt`。
   - **只留喺各人本機 `localStorage` 嘅欄位**（唔好同步）：`themeId`, `bgDim`。
3. **分享連結**：
   - 喺 `shareModal` 入面嘅「複製邀請訊息」自動附帶完整公開網址：`https://<username>.github.io/<repo>/?room=${state.roomCode}`，方便朋友一撳即入觀戰。
4. **注意 `firestore.rules` 嘅 `allow read`**：
   - 由於目前冇用 Firebase Auth，`hostKey` 如果直接放喺同一個 Document 內，理論上技術人員可以透過 DevTools 讀到。一般同朋友自用已經好安全；如果想做到**零洩漏絕對防作弊**，可進一步改為：**Document 只存 `hostKeyHash`（SHA-256），由房主寫入時傳送 `hostKey` 俾 Firestore Rule 用 `hashing.sha256()` 比對**（或者啟用 Firebase Anonymous Auth 記錄 `hostUid`）。
