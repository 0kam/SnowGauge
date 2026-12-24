<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/logo_dark_800.png">
    <img src="docs/assets/logo/logo_light_800.png" alt="SnowGauge" width="480">
  </picture>
</p>

# SnowGauge

**[SnowGauge ドキュメント](https://0kam.github.io/SnowGauge/)**　[利用ガイド](https://0kam.github.io/SnowGauge/#guide) ・ [技術資料](https://0kam.github.io/SnowGauge/#reference) ・ [検証記録](https://0kam.github.io/SnowGauge/#reports)

山岳・亜高山帯の無人サイトで 2 年間の連続運用を目指す、低価格・低消費電力の積雪深ロガーです。
近赤外レーザー測距（TFmini Plus / TSD20）で雪面までの斜距離を測り、IMU の傾斜で補正して積雪深に換算します。
スマホ（Android Chrome）の Web Bluetooth ページで時刻合わせ・データ回収・設定を行います。

*SnowGauge is a low-cost, low-power snow-depth logger (NIR laser ToF + XIAO nRF52840 Sense, Zephyr firmware, Web Bluetooth field app). Documentation is in Japanese; the developer docs (`firmware/README.md`, `docs/app/README.md`, `docs/record_format.md`) are in English.*

## 使用中の本体を更新する方へ

1. [回収アプリ](https://0kam.github.io/SnowGauge/app/)のパネル 1 で **アプリ版 2026-12-24a** 以降を確認します。古い画面が残る場合はオンラインで開き直します。
2. 同期や基準変更の前に、原本・CSV・診断の ZIP を保存して内容を確認します。Bluetooth が使えない場合は [USB 回収](https://0kam.github.io/SnowGauge/app/usb.html) または[オフライン用ファイル](https://github.com/0kam/SnowGauge/releases/download/fw-2026-12-24/SnowGauge-USB.html)を使います。
3. [fw-2026-12-24](https://github.com/0kam/SnowGauge/releases/tag/fw-2026-12-24) のセンサーに合う版を[手順に沿って書き込み](docs/03_firmware.md)、時刻、基準、次回予定、両保存先を確認します。TSD20 はファイル名に `_tsd20` が付きます。

## はじめての方へ（この順に読む）

| 段階 | 読むもの | 内容 |
|---|---|---|
| 1. 部品を買う | [docs/01_parts.md](docs/01_parts.md)（[CSV](docs/01_parts.csv)） | 購入リスト。基板版・ブレッドボード版・TSD20 版の差分 |
| 2. 組み立てる | [docs/02_assembly.md](docs/02_assembly.md) | ブレッドボード（[配線ガイド](https://0kam.github.io/SnowGauge/breadboard_guide.html)）／基板 v1.2／筐体（検討中） |
| 3. ファームを書く | [docs/03_firmware.md](docs/03_firmware.md) | [Release](https://github.com/0kam/SnowGauge/releases) からダウンロードして USB で書き込み |
| 4. アプリを入れる・使う | [docs/04_app.md](docs/04_app.md) | **アプリ: https://0kam.github.io/SnowGauge/app/** 設置時・巡回時の手順 |
| 5. データを見る | [docs/05_data.md](docs/05_data.md) | CSV の列、品質フラグ、積雪深の再計算 |
| 6. USB で回収する | [回収手順](docs/06_usb_recovery.md) | BLE で回収できないときの読取専用ツール |

文書一覧と「どこを直すとき何を更新するか」は [docs/README.md](docs/README.md) にあります。

## 現地アプリ

スマホの Chrome で https://0kam.github.io/SnowGauge/app/ を開き「ホーム画面に追加」すると、圏外でも起動するアプリになります（[使い方](docs/04_app.md)）。本体なしで画面を試すには [デモ表示](https://0kam.github.io/SnowGauge/app/?demo=1)。

<table align="center"><tr>
  <td valign="top" width="25%"><img src="docs/assets/screenshots/app_1_sync.png" alt="同期"></td>
  <td valign="top" width="25%"><img src="docs/assets/screenshots/app_2_data.png" alt="観測データ"></td>
  <td valign="top" width="25%"><img src="docs/assets/screenshots/app_3_schedule.png" alt="観測スケジュール"></td>
  <td valign="top" width="25%"><img src="docs/assets/screenshots/app_4_calibration.png" alt="設置・基準設定"></td>
</tr><tr>
  <td align="center">1. 接続状況と同期</td><td align="center">2. 観測データ</td><td align="center">3. スケジュール</td><td align="center">4. 設置・基準設定</td>
</tr></table>

## 主な仕様

- 近赤外 ToF による測距。TFmini Plus と TSD20 の 2 種類に対応
- MCU: Seeed XIAO nRF52840 Sense（BLE、IMU 内蔵）、Zephyr（nRF Connect SDK v3.4.0）
- 電源はリチウム単 3（Energizer L91）×4。消費電流の過去の実測条件は[測定記録](docs/measurements/)を参照
- 1 回 40 バイトを内蔵フラッシュ（7,884 枠）と外部 QSPI フラッシュへ記録。内蔵の残り枠と外部の残量は別々に確認
- 通信: BLE（アドバタイズに電池・件数・最終値、SMP でファイル取得と時刻同期、キャリブレーション用 GATT）
- 現地 UI: Web Bluetooth ページ（PWA、オフライン動作、手袋前提の大きなボタン）

## 開発者向け

- 設計仕様書（要件・設計判断・改版履歴）: [SnowGauge_設計仕様書_v0.17.md](SnowGauge_設計仕様書_v0.17.md)
- 基板（KiCad、ガーバー、ピンマップの正）: [pcb/README.md](pcb/README.md)
- ファームウェアのビルド・シェル: [firmware/README.md](firmware/README.md)
- アプリの構成（SMP クライアントの流用方法）: [docs/app/README.md](docs/app/README.md)
- レコード形式・CSV 列定義: [docs/record_format.md](docs/record_format.md)
- 作業引き継ぎ（AI エージェント向け）: [CLAUDE.md](CLAUDE.md)

## 検証記録

[外部フラッシュの再現試験](docs/measurements/2026-12-24_qspi_storage.md) と [記録保全・回収・校正の検証](docs/measurements/2026-12-24_field_reliability.md) に、試験条件、対策の効果と未確認事項をまとめています。
