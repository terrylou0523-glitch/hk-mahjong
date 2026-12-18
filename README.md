# 港式麻雀計數機 · 動漫主題即時同步版

🌐 **公開網址（GitHub Pages）**：https://terrylou0523-glitch.github.io/hk-mahjong/

## 功能特色

- **計錢規則**：3 番起 ($8) · 10 番封頂 ($128) · 半辣上 · 出銃全包 · 自摸三家各付半（支援勾選包自摸及詐糊罰款）
- **4 部手機即時同步**：開房房主將 `?room=MJ-XXXXXX` 觀戰連結分享去 WhatsApp 群組，其餘三家無須登入即可即時同步睇到最新輸贏、每鋪明細同數據統計
- **零洩漏資料庫鎖權限**：房間文件只儲存私密 `hostKey` 的 SHA-256 雜湊值（`hostKeyHash`），所有寫入均須透過一次性原子驗證憑證核對，確保只有開房房主本機可以記分、改名或刪鋪
- **視覺設計**：Liquid Glass 液態玻璃介面 · 36 位日本動漫角色頭像 · 10 款動漫 UI 主題背景（背景主題及遮罩深淺各自儲於本機，唔會覆蓋其他玩家）
- **數據統計**：四家淨額走勢圖、番數分佈圖、食糊率／自摸率／出銃率、恩怨提款機矩陣
- **散場找數**：最少轉帳次數演算法 · 一鍵複製 WhatsApp 戰報

## 檔案結構

- `index.html`：單頁應用程式（內嵌 36 位角色頭像及 10 款背景素材 + Firebase Firestore 即時同步）
- `firestore.rules` / `firebase-blueprint.json`：Firestore 安全規則與資料結構藍圖
- `firebase-applet-config.json` / `.firebaserc`：Firebase Web App 與 Firestore Enterprise 資料庫設定
- `manifest.json`：PWA 主畫面捷徑設定
- `ANTIGRAVITY_PROMPT.md`：原始需求與規格說明
