# M0 Android Emulator 分享與 SQLite 持久性測試

使用 Android API 35 Google APIs 模擬器。從 Expo 設定透過 Gradle 建置內含 JavaScript 的 QA APK，然後透過 adb 發送 text/plain 系統 ACTION_SEND 至智慧收藏 App。

流程：安裝 APK；發送測試網址；等候接收與 SQLite 保存；強制關閉 App；重開 App；以 UIAutomator 尋找剛剛分享的公開測試 URL。失敗時可從 GitHub Actions 取得匿名測試 URL 畫面與 UI XML 證據。

這是 Android 模擬器的分享→本機保存→重啟顯示驗證，仍不是 Instagram/Threads/YouTube 真實來源 App 或 iPhone Sharesheet 實機驗收。此工作流程僅在自身測試檔改動或手動觸發時執行，以節省 Actions 額度。
