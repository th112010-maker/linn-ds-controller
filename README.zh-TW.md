# LINN DS 控制器 LINN DS Controller

<img src="docs/mascot.svg" alt="吉祥物小瀑：一滴戴耳機的水。蘇格蘭語的 linn 是瀑布，或瀑布下的水潭。" width="150" align="right">

[English](README.md) | **繁體中文**

控制 LINN DS / DSM 網路播放器的 Windows 桌面程式，支援跨網段 LINN 播放器控制、排程播放，以及把 YouTube 的聲音送到 LINN。

透過 LINN 的 OpenHome（UPnP）服務控制，不分系列：Klimax、Akurate、Majik、Selekt、Sneaky 等 DS 與 DSM，只要韌體是 Davaar 以後的版本即可。程式依每台播放器實際提供的服務顯示功能，不寫死型號。

![正在播放頁：封面、播放控制、播放器資訊與播放佇列](docs/screenshots/zh/now-playing.png)

截圖使用模擬的播放器與音樂伺服器。

## 為什麼做這個程式

LINN 原本有自己的控制軟體 **Linn Kazoo**，包含 Windows 版。後來情況變了：

- **Kazoo 已停止開發**：LINN 的文件註明「Aug 2023 - Ceased all development」。[^1]
- **接手的 Linn App 沒有 Windows 版**：只提供 iOS、macOS 和 Android。[^2]

Microsoft Store 目前仍列有舊的 Kazoo[^3]，但不會再有新功能或修正。也就是說，LINN 現在沒有持續維護的 Windows 控制軟體。

另外台灣地區的 Microsoft Store 則是確定無法下載安裝 LINN Kazoo，這也是為什麼會有這個程式的理由之一。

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

**請在 Windows 電腦下載並開啟安裝檔。** 手機、平板，以及 LINE、微信、Messenger 等聊天軟體裡的檔案預覽都無法開啟，會出現「暫不支援開啟該類型的檔案」之類的訊息。如果安裝檔是別人在聊天軟體傳給你的，先「另存新檔」存到電腦，再到檔案總管雙擊開啟。第一次開啟時 Windows SmartScreen 可能提示安裝檔沒有簽章，選「其他資訊」再選「仍要執行」。

**更新**：從 3.1.1 起，程式啟動 15 秒後會向 GitHub 查詢有沒有新版本，之後每天一次。有新版時會跳出通知，按「立即更新」後程式會下載安裝檔，並確認它的 SHA-256 和 GitHub 上公布的相同；下載完成後按「安裝並重新啟動」，程式會關閉、安裝新版，再自動開啟。設定、排程與合輯都會保留。查詢時不會傳送你的任何資料，可以在「設定 › 關於」關閉，或手動檢查。自動安裝只支援 Windows，其他系統的通知會連到下載頁。3.1.1 以前的版本要先手動更新一次。

| 版本 | 主要內容 |
| --- | --- |
| 3.3.0 | 右側欄可以收合；播放 YouTube 時，影片的播放鍵與「停止影片」移到底部列，網頁音量太小時會提醒；音訊格式顯示實際送出的格式；網址列更容易核對；編輯排程改成兩欄 |
| 3.2.2 | 黑色機身的下拉選單看得清楚了（原本展開後是白底白字）；README 換上新的截圖 |
| 3.2.1 | 左下角加上吉祥物小瀑與版本號；檔案管理員新增「完整名稱」按鈕可顯示完整名稱，資料夾欄可拖曳調整寬度 |
| 3.2.0 | 參考黑色與銀色音響機身的兩種外觀：黑色機身（拉絲金屬）與銀色機身（霧面鋁加黑色玻璃顯示窗） |
| 3.1.4 | 新的程式圖示（播放鍵送出音波）；吉祥物小瀑出現在歡迎畫面與「關於」 |
| 3.1.3 | 新安裝的程式預設為英文介面（一鍵切換繁體中文）；英文介面統一寫成 LINN |
| 3.1.2 | YouTube 的聲音改用 Songcast 送到 LINN，和畫面幾乎同步（之前晚 3–5 秒） |
| 3.1.1 | 自動更新；安裝檔附上 GPL-3.0 授權條款；不再預設要掃描的網段 |
| 3.1.0 | YouTube Music 與 YouTube 直接放進程式，可登入自己的帳號；只把 YouTube 的聲音以 24 位元送到 LINN |
| 3.0.1 | 輸入欄位可用滑鼠右鍵剪下、複製、貼上 |
| 3.0.0 | 新增 YouTube 頁：建立自己的合輯，聲音送到 LINN |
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
- YouTube：在程式裡使用 YouTube Music 與 YouTube，登入自己的帳號（含 Premium），聲音送到 LINN（Windows）；也可以貼上網址建立自己的合輯
- 顯示封面、編碼格式、取樣率、位元率、韌體版本與音量分貝
- 同網段自動搜尋；不同網段可設定掃描範圍，或直接輸入 IP

介面分成幾頁：

| 頁面 | 內容 |
| --- | --- |
| 正在播放 | 封面、播放控制，下方依分類瀏覽音樂、電台與 Pins |
| 音樂庫 | 完整的瀏覽與搜尋，可整張專輯或整位演出者播放。進入下一層後，上方有「回上一層」與路徑；「資料夾」可切換縮圖或檔案管理員（左側資料夾樹、右側清單；中間的分隔線可拖曳調整寬度，「完整名稱」會把過長的名稱換行顯示，不截短） |
| YouTube | YouTube Music、YouTube 網站與自己的合輯，控制播放與聲音要送到哪裡 |
| 播放佇列 | 排序、移除、清空 |
| 控制 | 切換音源、Songcast、待機 |
| 排程 | 自動播放與結束 |
| 系統 | 播放器與音樂伺服器清單、掃描、手動加入 |

![音樂庫：依專輯瀏覽 NAS 上的音樂](docs/screenshots/zh/library.png)

右上角切換播放器。音樂庫與正在播放頁的搜尋欄旁邊有「點選」，決定點選曲目時要立即播放、排在下一首或加到最後。播放器卡片右上角的按鈕可以收合右側欄，只留一條顯示房間與音源的窄邊，讓音樂庫和 YouTube 有更多空間；按窄邊上的按鈕就會展開。程式會記住你的選擇。外觀參考黑色與銀色的音響機身，有兩種：黑色機身（拉絲金屬，預設）與銀色機身（噴砂霧面鋁，音量列是黑色玻璃顯示窗）。可在「設定 › 外觀」切換，或選「跟隨系統」。

![銀色機身](docs/screenshots/zh/now-playing-silver.png)

介面有繁體中文和英文。按左側最下方的「English」或「繁體中文」立即切換，不必重新啟動，播放也不會中斷；新安裝的程式預設為英文，也可以在「設定 › 語言」改成跟隨作業系統；更新版本不會改變你原本使用的語言。只有日期欄位的提示字要等下次啟動才會換。曲名、房間名稱等來自播放器與音樂伺服器的內容不翻譯。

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

1. 在「設定 › 要掃描的網段」每行填一個，例如 `192.168.99.0/24`、`192.168.1.10-50`、`10.0.0.5`。
2. 儲存後會立刻掃描。找到的播放器會被記住，下次開啟直接連線。

路由器或防火牆需要允許電腦連到播放器的這些連接埠：

| 連接埠 | 用途 |
| --- | --- |
| TCP 55178 | 控制與狀態（必要） |
| TCP 23 | 掃描時讀取播放器的識別碼；記住之後就不再需要 |
| TCP 50001、8200、9000、26125、32469 | 尋找 Synology、MiniDLNA、Twonky、Asset、Plex 音樂伺服器 |

播放器是自己向音樂伺服器取檔的，所以播放器所在的網段也要能連到音樂伺服器。

**狀態更新**：同網段時播放器會主動通知變更。滑鼠停在右側的「網路」可以看到目前的方式。LINN 會拒絕其他網段的事件訂閱，這時程式改為每秒讀取狀態，功能完全相同。

## 播放 YouTube

「YouTube」頁上方有三個分頁：

| 分頁 | 內容 |
| --- | --- |
| YouTube Music | 官方的 YouTube Music 網站，直接在程式裡使用 |
| YouTube | 官方的 YouTube 網站 |
| 我的合輯 | 貼上影片或播放清單網址建立的合輯，存在這台電腦，在瀏覽器的小視窗播放 |

![在程式裡使用 YouTube Music](docs/screenshots/zh/youtube-music.png)

1. 第一次使用時，在網站右上角按「登入」，用你的 Google 帳號登入。登入只需一次，Premium 會員可免廣告。
2. 在網站裡照平常方式選歌、播放清單或影片。開始播放時，程式會先接好選取的 LINN 再出聲。
3. 底部的播放鍵、上下首、跳轉和 LINN 音量都可以控制網站；切到其他頁面時音樂不會停。YouTube 網頁裡的音量也會影響送到 LINN 的聲音：低於 100% 或靜音時，底部會提醒，按「調回 100%」就會恢復。
4. 按底部的「停止影片」結束，LINN 會回到原本的音源，播放佇列不變。

送出聲音時，右側的播放器資訊顯示實際送出的格式：PCM、24 bit / 48 kHz。傳送時不會再壓縮，但 YouTube 的聲音本身是有損壓縮。

![在程式裡播放 YouTube 影片，聲音送到客廳的 LINN；影片與「停止影片」在底部列](docs/screenshots/zh/youtube-linn.png)

播放時「正在播放」頁也會顯示 YouTube 的內容，可以用同樣的按鈕控制：

![正在播放頁顯示 YouTube 影片](docs/screenshots/zh/youtube-now-playing.png)

網站上方的列有上一頁、下一頁、重新整理、首頁和目前的網址。登入時請確認網址是 `https://accounts.google.com`。按 Enter 或 F6 可以用鍵盤操作網站，再按 F6 回到控制器。

使用前要知道：

- **已在真機上實測**：在 Majik DSM 上播放，並在程式裡登入自己的帳號、選用自己的播放清單，都正常。
- **建議登入**。沒登入時，YouTube 常在播放約 40 秒後停止供應這類程式。
- Google 對內嵌在程式裡的瀏覽器的登入規定可能改變；萬一無法登入，請改用「我的合輯」。
- **只送 YouTube 網站的聲音**，以 48 kHz、24 位元的無損 PCM 傳送，其他程式的音效不會混進去。聲音品質取決於 YouTube 本身（有損壓縮），程式不會再降低它。
- **送到 LINN 只支援 Windows**，其他系統只能在電腦上播放。
- **電腦要開著，程式也要開著**（視窗可以縮小）。
- 暫停超過一分鐘會停止傳送；再按播放就重新連接。
- **聲音和畫面幾乎同步**：從 3.1.2 起改用 Songcast 把聲音送到 LINN，LINN 預設只緩衝 200 毫秒，不像網路電台串流要緩衝 3–5 秒。如果偶爾斷音，可以在「設定 › 進階連線設定」把 Songcast 延遲調高。沒有 Songcast 音源的機種會自動改用網路電台方式。
- 不能排程，也不能和 NAS 的曲目混在同一個佇列。
- 程式不會下載影片或取出音訊檔，也不會改動網站內容或廣告。
- 登入資料只存在這個程式，與你平常用的瀏覽器分開。要登出，按網址列右側的「⋮」選「登出並清除 YouTube 資料」。
- 其他網站的連結會在你的預設瀏覽器開啟。

「我的合輯」用的是瀏覽器小視窗，送的是整台電腦的聲音，這段期間電腦喇叭會靜音；第一次開啟時可能要在小視窗按一下播放。

### LINN 收不到聲音

平常是電腦連到 LINN，播放 YouTube 時則相反，由 **LINN 連到電腦**的 55190 埠（Songcast 用 UDP，網路電台方式用 TCP），所以 Windows 防火牆必須允許：

1. 在「開始」搜尋「允許應用程式通過 Windows 防火牆」並開啟。
2. 按「變更設定」，找到「LINN DS Controller」。
3. 勾選它，以及右邊目前使用的網路（私人或公用），按「確定」。

LINN 與電腦在不同網段時，路由器也要允許 LINN 連到電腦的這個連接埠。連接埠可在「設定 › 進階連線設定」更改。程式只把聲音送給選取的那台 LINN；網路電台方式的串流網址還含有隨機字串。

## 排程播放

在「排程」頁新增，例如週一至週五 09:00 播放電台、18:00 進入待機。每個排程可以設定播放器、星期、起訖時間（可跨日）、內容、開始時的音量，以及結束時停止或待機。

![排程頁：平日早上播電台、晚上接續播放佇列，週末的排程已停用](docs/screenshots/zh/schedules.png)

![編輯排程：名稱、播放器、星期、時間、播放內容與音量](docs/screenshots/zh/schedule-edit.png)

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

## 商標與作者

「LINN」、「DS」與「DSM」是 Linn Products Limited 的商標。這個程式是透過 OpenHome（UPnP）協定獨立開發的第三方控制程式，與 Linn Products Limited 沒有關係，也未經其認可或支援。

YouTube 與 YouTube Music 是 Google LLC 的商標。程式裡顯示的是 YouTube 官方網站，使用時適用 YouTube 的服務條款。

作者：th112010-maker。Copyright © 2026 th112010-maker。

## 授權

本程式是自由軟體，依自由軟體基金會發布的 GNU 通用公共授權條款第 3 版（GPL-3.0）授權，你可以再散布或修改。本程式不提供任何擔保，詳見 [LICENSE](LICENSE)（英文原文，具法律效力的是英文版）。

## 開發

```
npm test        自動測試（使用模擬的 DS 與音樂伺服器，不會動到真機）
npm run mock    啟動模擬裝置，沒有真機也能試用介面
```

環境變數 `LINN_DS_BROWSER` 可指定「我的合輯」使用的瀏覽器，格式是 JSON 陣列，例如 `["C:/path/chrome.exe"]`。

- `src/core/` 搜尋、UPnP 通訊與播放器控制，純 Node.js，沒有執行期相依套件
- `src/main/` Electron 主程序
- `src/locales/en.json` 英文字典。程式裡直接寫繁體中文並以它為索引，新增文字後要在這裡補上英文；漏了 `npm test` 會指出來
- `src/core/updater.js` 向 GitHub 查詢新版本，下載並驗證安裝檔
- `src/core/songcast.js` 用 Songcast（OpenHome 單點傳送）把聲音低延遲地送到 LINN
- `src/core/caster.js` 把聲音做成 LINN 能播放的串流；`src/main/site.js` 與 `site-preload.js` 是程式裡的 YouTube 網站；`src/core/playerpage.js` 與 `src/player/` 是合輯用的瀏覽器播放視窗
- `src/renderer/` 介面：`player.js` 播放與佇列、`library.js` 音樂瀏覽、`tree.js` 資料夾樹、`schedule.js` 排程、`youtube.js` 合輯與影片控制、`site.js` 網站的位置與導覽列、`cast.js` 擷取聲音、`update.js` 更新通知、`app.js` 導覽與設定、`i18n.js` 語言
- `test/mock/` 模擬的 DS 與音樂伺服器

服務定義依據 [openhome/ohPipeline](https://github.com/openhome/ohPipeline) 與 [LINN 開發者文件](https://docs.linn.co.uk/wiki/index.php/Developer:LPEC)。本程式與 Linn Products Ltd 無關。
