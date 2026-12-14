# LINN DS 控制器

控制 LINN DS / DSM 網路播放器的 Windows 桌面程式，支援跨網段與排程播放。

透過 LINN 的 OpenHome（UPnP）服務控制，不分系列：Klimax、Akurate、Majik、Selekt、Sneaky 等 DS 與 DSM，只要韌體是 Davaar 以後的版本即可。程式依每台播放器實際提供的服務顯示功能，不寫死型號。

## 為什麼做這個程式

LINN 原本有自己的控制軟體 **Linn Kazoo**，包含 Windows 版。後來情況變了：

- **Kazoo 已停止開發**：LINN 的文件註明「Aug 2023 - Ceased all development」。[^1]
- **接手的 Linn App 沒有 Windows 版**：只提供 iOS、macOS 和 Android。[^2]

Microsoft Store 目前仍列有舊的 Kazoo[^3]，但不會再有新功能或修正。也就是說，LINN 現在沒有持續維護的 Windows 控制軟體。

### LINN 為什麼停止 Kazoo

LINN 沒有公開說明完整原因，至少我們沒有找到正式公告。可以查到的相關事實有：

- **改以新的 Linn App 取代**：LINN 的文件直接寫明 Linn App「replaced Kazoo」。[^4]
- **TIDAL 停止支援 Kazoo**：從 2023 年 4 月起，所有平台的 Kazoo 都不能再使用 TIDAL，LINN 建議改用新的 App。四個月後 Kazoo 停止開發。[^1]
- **配套的 Kazoo Server 也停止維護**：2024 年 1 月公告，理由是 Windows、Mac 與 QNAP 的安全性規定不斷變動。[^5]

從這些事實推測，LINN 是把開發集中到新的 App，不再維護舊的桌面版。這是推測，不是 LINN 的說法；安全性規定的理由也只針對 Kazoo Server，不是 Kazoo 本身。

### 我們另外需要的功能

除了要能在 Windows 上使用，還有兩個實際需求：

- **跨網段控制**：電腦和播放器在不同網段，一般的 UPnP 自動搜尋找不到，需要能掃描並控制其他網段的播放器。
- **排程播放**：上班日定時播放音樂或電台，時間到自動停止，假日不播放。

所以完成了這個 Windows 版的 LINN 控制器。程式也能在 macOS 與 Linux 打包，但目前只在 Windows 上實際測試過。

[^1]: LinnDocs，[Series 3 Setup](https://docs.linn.co.uk/wiki/index.php/Series_3_Setup)
[^2]: Linn，[Software & Apps](https://www.linn.co.uk/software)
[^3]: Microsoft Store，[Linn Kazoo](https://apps.microsoft.com/detail/9nblggh4np11)
[^4]: LinnDocs，[Control of the Linn network music player](https://docs.linn.co.uk/wiki/index.php/Template:General:Tablet-PC_Control)
[^5]: LinnDocs，[Kazoo Server setup Manual](https://docs.linn.co.uk/wiki/index.php/Kazoo_Server_setup_Manual)

以上資料查閱於 2026 年 12 月。

## 下載

到本專案的 **Releases** 頁下載 Windows 安裝檔（64 位元），一般使用者選最新版即可。新版可以直接安裝在舊版上，設定和排程會保留。

| 版本 | 主要內容 |
| --- | --- |
| 2.2.0 | 資料夾可切換縮圖或檔案管理員；每一層都能回上一層 |
| 2.1.0 | 繁體中文與英文介面切換；修正部分播放器離線後仍顯示已連線 |
| 2.0.0 | 全新介面 |
| 1.1.1 | 播放器進入待機後，排程也能接續上次的位置 |
| 1.1.0 | 新增排程播放 |
| 1.0.0 | 第一版 |

## 功能

- 播放、暫停、上下首、跳轉、重複、隨機、待機、切換音源
- 音量與靜音，遵守播放器本身的上限，也可另設安全上限
- 播放佇列：排序、移除、清空
- 音樂庫：依演出者、專輯、曲目、類型、播放清單或資料夾瀏覽 NAS 等 UPnP 音樂伺服器，可搜尋、立即播放、排下一首、加到最後。伺服器本身不支援搜尋時（例如 Synology），由程式讀取曲目清單後比對
- 電台預設、Pins、Songcast 跟隨其他房間
- 排程：指定星期、開始與結束時間，自動播放電台或播放佇列，可排除假日
- 顯示封面、編碼格式、取樣率、位元率、韌體版本與音量分貝
- 同網段自動搜尋；不同網段可設定掃描範圍，或直接輸入 IP

介面分成幾頁：

| 頁面 | 內容 |
| --- | --- |
| 正在播放 | 封面、播放控制，下方依分類瀏覽音樂、電台與 Pins |
| 音樂庫 | 完整的瀏覽與搜尋，可整張專輯或整位演出者播放。進入下一層後，上方有「回上一層」與路徑；「資料夾」可切換縮圖或檔案管理員（左側資料夾樹、右側清單） |
| 播放佇列 | 排序、移除、清空 |
| 控制 | 切換音源、Songcast、待機 |
| 排程 | 自動播放與結束 |
| 系統 | 播放器與音樂伺服器清單、掃描、手動加入 |

右上角切換播放器。底部的「點選」決定點選曲目時要立即播放、排在下一首或加到最後。外觀預設深色，可在設定改成淺色或跟隨系統。

介面有繁體中文和英文。按左側最下方的「English」或「繁體中文」立即切換，不必重新啟動，播放也不會中斷；預設跟隨作業系統的語言，可在「設定 › 語言」指定。只有日期欄位的提示字要等下次啟動才會換。曲名、房間名稱等來自播放器與音樂伺服器的內容不翻譯。

沒有顯示「空間最佳化」，因為 LINN 沒有對外提供這項資訊。Qobuz 與 TIDAL 需要服務商授權，無法直接瀏覽；在 LINN App 把內容存成 Pins 後，可從 Pins 播放。

沒有音量控制的 DS，若同一個房間裡有一台網路前級，音量會自動改由前級控制。

## 執行

需要 [Node.js](https://nodejs.org/) 22 以上。

```
npm install
npm start
```

如果 `npm start` 說找不到 Electron，先執行一次 `npx install-electron`。

## 打包

```
npm run dist:win      Windows 安裝檔與免安裝 zip
npm run dist:mac      macOS dmg（Apple Silicon 與 Intel），只能在 Mac 上執行
npm run dist:linux    Linux AppImage 與 deb，需在 Linux 上執行
```

成品在 `dist/`。

安裝檔沒有購買程式碼簽章，第一次開啟時：

- Windows 會出現 SmartScreen 提示，選「其他資訊」再選「仍要執行」。
- macOS 到「系統設定 › 隱私權與安全性」選「強制打開」，並允許使用「區域網路」，否則找不到播放器。

## 控制其他網段的播放器

UPnP 的自動搜尋（SSDP 多播）不會跨過路由器，所以其他網段要主動掃描：

1. 在「設定 › 要掃描的網段」每行填一個，例如 `192.168.99.0/24`、`192.168.1.10-50`、`10.0.0.5`。預設已填 `192.168.99.0/24`。
2. 儲存後會立刻掃描。找到的播放器會被記住，下次開啟直接連線。

路由器或防火牆需要允許電腦連到播放器的這些連接埠：

| 連接埠 | 用途 |
| --- | --- |
| TCP 55178 | 控制與狀態（必要） |
| TCP 23 | 掃描時讀取播放器的識別碼；記住之後就不再需要 |
| TCP 50001、8200、9000、26125、32469 | 尋找 Synology、MiniDLNA、Twonky、Asset、Plex 音樂伺服器 |

播放器是自己向音樂伺服器取檔的，所以播放器所在的網段也要能連到音樂伺服器。

**狀態更新**：同網段時播放器會主動通知變更。滑鼠停在右側的「網路」可以看到目前的方式。LINN 會拒絕其他網段的事件訂閱，這時程式改為每秒讀取狀態，功能完全相同。

## 排程播放

在「排程」頁新增，例如週一至週五 09:00 播放電台、18:00 進入待機。每個排程可以設定播放器、星期、起訖時間（可跨日）、內容、開始時的音量，以及結束時停止或待機。

- 排程由這個程式執行，**時間到時電腦必須開著並登入**。有啟用的排程時，關閉視窗會留在系統匣；要完全結束請在圖示按右鍵選「結束」。
- 同一頁可以設定「登入電腦時自動啟動」（Windows、macOS 的安裝版）與「不讓電腦自動睡眠」。手動睡眠、關機或闔上筆電不在此限。
- 電腦晚開機或剛恢復時，只要還在時段內就會補播。播放器離線會每 30 秒重試，直到結束時間；連續失敗會跳出系統通知。
- 中途手動停止後，當天不會再自動打開。在時段中途新增或修改排程，也不會馬上播放，但仍會在結束時間停止。
- 「接續上次的位置」由程式記住曲目與秒數，所以播放器進入待機後也能接著播。LINN 待機後會先從頭播放該曲，程式隨即跳到記下的位置，開頭可能聽到一兩秒。若之後換過曲目，就從新的曲目播放。
- 「不播放的日期」適用於所有排程，用來排除國定假日與連假。
- 結束時若正在用唱盤、HDMI 等其他音源，不會打斷。
- 只在一台電腦上設定同一個排程，避免兩台同時控制。

## 快速鍵

| 按鍵 | 動作 |
| --- | --- |
| 空白鍵 | 播放或暫停 |
| Backspace、Alt+↑ 或 Alt+← | 音樂庫回上一層（滑鼠側邊的上一頁鍵也可以） |
| Ctrl / ⌘ + ← → | 上一首、下一首 |
| Ctrl / ⌘ + ↑ ↓ | 音量加減 |

## 開發

```
npm test        自動測試（使用模擬的 DS 與音樂伺服器，不會動到真機）
npm run mock    啟動模擬裝置，沒有真機也能試用介面
```

- `src/core/` 搜尋、UPnP 通訊與播放器控制，純 Node.js，沒有執行期相依套件
- `src/main/` Electron 主程序
- `src/locales/en.json` 英文字典。程式裡直接寫繁體中文並以它為索引，新增文字後要在這裡補上英文；漏了 `npm test` 會指出來
- `src/renderer/` 介面：`player.js` 播放與佇列、`library.js` 音樂瀏覽、`tree.js` 資料夾樹、`schedule.js` 排程、`app.js` 導覽與設定、`i18n.js` 語言
- `test/mock/` 模擬的 DS 與音樂伺服器

服務定義依據 [openhome/ohPipeline](https://github.com/openhome/ohPipeline) 與 [LINN 開發者文件](https://docs.linn.co.uk/wiki/index.php/Developer:LPEC)。本程式與 Linn Products Ltd 無關。
