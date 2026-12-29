# Zinger 圖資與測速一鍵更新工具（網頁版）

在瀏覽器裡，把 Zinger CN-DB75T0CW 的原廠 `AppUpd.spd` 更新成包含政府公開測速點與部分 OpenStreetMap 道路速限的完整 `AppUpd.spd`。

- 檔案只在你的瀏覽器本機處理，不會上傳，原始檔也不會被修改。
- 網頁：https://solortian.github.io/zinger-map-updater/

## 使用方式

1. 從原廠下載更新檔並解壓縮，取得 `AppUpd.spd`：
   - [中華三菱官方導航圖資下載專區](https://www.mitsubishi-motors.com.tw/download.php?type=1)
   - [台灣松下原廠更新檔 TW_R1_PA30M_027_DN.exe](https://pmst.panasonic.com.tw/service/menu/download/Hybrid/CN-DB75/25Q3/TW_R1_PA30M_027_DN.exe)（適用 CN-DB75T0CW，軟體版本 TW_R1_PA30M_027_DN；這是自動解壓縮檔，需先解壓出 `AppUpd.spd`）
   - [原廠更新步驟說明 PDF](https://pmst.panasonic.com.tw/service/menu/download/Hybrid/CN-DB75/25Q3/CN-DB75_GPS%E8%BB%9F%E9%AB%94%E5%9C%B0%E5%9C%96%E6%9B%B4%E6%96%B0%E6%AD%A5%E9%A9%9F_027.pdf)
2. 在網頁載入電腦中的 `AppUpd.spd`。
3. 按「一鍵產生更新後的 AppUpd.spd」，完成後下載 `AppUpd.spd`。

## 輸出內容

- 既有測速點更新 58 筆，新增政府測速點 199 筆，測速點由 8,541 筆變為 8,740 筆。
- 依 OpenStreetMap 更新 92 筆道路速限。
- 圖資版本沿用原廠編碼，把台北時間當天日期以十進位存入、在車機上以十六進位顯示（原廠 `TW.1350061` 即 20250721，20261229 為 `TW.135296D`）；軟體版本標籤則直接加上 `_YYYYMMDD`。
- 容器格式維持原廠 AS_V27（617 個檔案、50 個目錄）。

不加日期標記時，輸出與 Windows 一鍵工具的輸出逐位元相同（1,296,119,599 bytes，SHA-256 `f84d70f21be874c6ee73a1dd0a444654402e561d894a9e5da470c7cb630a744a`）。

## 資料日期

內附的比對結果（`data/verified_plan.json`）使用 2026-12-28 的政府測速點資料與 2026-12-28 的 OpenStreetMap 台灣圖資。網頁不會即時重新比對；資料更新後需要更新這份比對結果。

網頁只接受與原廠檔（1,296,108,038 bytes，SHA-256 `7890e952…0a02`）相符的 `AppUpd.spd`，會檢查檔案大小以及相關內部檔案的 SHA-256。

## 測試

    node --test tests/engine.test.js

若要與 Python 參考解析器交叉比對，設定 `ZINGER_PY_REF`；若要跑實檔測試，設定 `ZINGER_OEM_SPD`（原廠檔不包含在本 repo）。

## 資料來源

- 內政部警政署「測速執法設置點」，政府資料開放平臺。
- © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors。

本工具為個人製作，與中華汽車、台灣松下無關。原始檔請保留作為備份；產出的更新檔尚未在實車上測試。
