# SnowGauge 文書一覧と更新マップ

[公開サイト](https://0kam.github.io/SnowGauge/) から [利用ガイド](https://0kam.github.io/SnowGauge/#guide)、[技術資料](https://0kam.github.io/SnowGauge/#reference)、[検証記録](https://0kam.github.io/SnowGauge/#reports) を閲覧・検索できます。このファイルは編集者向けの索引です。

## 読む順（ユーザー向け）

| # | 文書 | 対象 | 内容 |
|---|---|---|---|
| 1 | [01_parts.md](01_parts.md) / [01_parts.csv](01_parts.csv) | 部品を買う人 | 購入リスト（BOM の唯一の正） |
| 2 | [02_assembly.md](02_assembly.md) | 組み立てる人 | ブレッドボード、基板 v1.2、筐体（検討中） |
| 2' | [breadboard_guide.html](https://0kam.github.io/SnowGauge/breadboard_guide.html) / [breadboard_guide_tsd20.html](https://0kam.github.io/SnowGauge/breadboard_guide_tsd20.html) | 同上 | ブレッドボード配線の図解（生成物。TFmini Plus 版 / TSD20 版、§5 に組み替え手順） |
| 3 | [03_firmware.md](03_firmware.md) | 書き込む人 | Release からのダウンロードと USB 書き込み |
| 4 | [04_app.md](04_app.md) | 現地作業する人 | アプリのインストールと設置・巡回手順 |
| 5 | [05_data.md](05_data.md) | 解析する人 | CSV の読み方、品質フラグ、再計算 |
| 6 | [06_usb_recovery.md](06_usb_recovery.md) | 回収する人 | BLE 不調時の USB 回収と保守引き継ぎ |

## 技術文書（開発者向け）

| 文書 | 内容 |
|---|---|
| [../SnowGauge_設計仕様書_v0.17.md](../SnowGauge_設計仕様書_v0.17.md) | 要件・設計判断・電力収支・改版履歴。全文改版制（変更のたびに版を上げてファイル名も変える） |
| [../pcb/README.md](../pcb/README.md) | **ピンマップと電気トポロジの正**。基板は `pcb/generate_board.py` から生成（手編集禁止） |
| [../firmware/README.md](../firmware/README.md) | ビルド、書き込み、ベンチ用シェルコマンド |
| [record_format.md](record_format.md) | 40 バイトレコード、フラッシュ配置、CSV 列定義 |
| [coordinate_system.md](coordinate_system.md) | **基板の取付姿勢と IMU 座標系、tilt / pitch / roll の定義の正**（図付き） |
| [app/README.md](app/README.md) | Web Bluetooth ページの構成と他ロガーへの流用 |
| [tsd20_protocol.md](tsd20_protocol.md) | TSD20（廉価版センサ）の UART 仕様とファームウェア変種の実装メモ |
| [measurements/](measurements/) | 実測記録（`YYYY-MM-DD_topic.md`） |
| [2026-12-24 運用対策の検証](measurements/2026-12-24_field_reliability.md) | 記録保全・回収・校正の試験結果と制約 |
| [archive/](archive/) | 旧版（v1.2 以前の回路。使わないこと） |
| [../CLAUDE.md](../CLAUDE.md) | AI エージェント向けの作業引き継ぎ（現状・決定事項・次の一手） |

## 更新マップ：何を変えたら、どの文書を直すか

| 変更 | 必ず更新するもの | あわせて確認 |
|---|---|---|
| **ピン割り当て・回路トポロジ** | `pcb/generate_board.py` → 再生成・DRC・ガーバー、`pcb/README.md`、`firmware/boards/*.overlay`、`docs/gen_breadboard.py`（PARTS）→ `breadboard_guide.html` と `--tsd20` で `breadboard_guide_tsd20.html` を再生成、`docs/assets/figures/gen_component_orientation.py`（部品の向きの図）を再実行 | 02_assembly.md、01_parts.md、仕様書 §4、CLAUDE.md の Key GPIO |
| **部品・数量・購入先** | `docs/01_parts.md` と `01_parts.csv` | 仕様書 §6（要約のみ）、`pcb/README.md` の追加部品欄 |
| **レコード形式**（フィールド追加・版上げ） | `firmware/src/record.h/.c`、`docs/record_format.md`、`docs/app/records.js` の `RECORD_SCHEMA`、`tools/decode_records.py` | 05_data.md、仕様書 §4.4 |
| **CSV の列** | `docs/app/records.js` の `CSV_COLUMNS`/`csvText`、`docs/record_format.md` | 05_data.md |
| **設定キー**（スケジュール・基準など） | `firmware/src/config.h/.c`、`docs/app/app.js` の `SETTINGS_SCHEMA` | 04_app.md、仕様書 §4.6 |
| **BLE**（アドバタイズ内容・GATT・SMP） | `firmware/src/ble_adv.h`、`cal_gatt.h`、`docs/app/app.js`/`smp.js` | 仕様書 §12、04_app.md |
| **アプリ UI** | `docs/app/app.js` の `APP_VERSION`、`index.html` と `usb.html` のスクリプトの版、`sw.js` の `VERSION` と `CACHE` | 04_app.md、06_usb_recovery.md、画面画像、旧版からの更新と圏外起動 |
| **ファームウェアのリリース** | 先に対応アプリを公開。GitHub Release（`fw-YYYY-MM-DD`、両センサーの .uf2 / _dfu.zip / .hex、`tools/build_usb.py` で作る SnowGauge-USB.html、SHA256SUMS） | README.md、03_firmware.md、06_usb_recovery.md、`firmware/README.md`、CLAUDE.md、仕様書 |
| **電流・電池寿命の実測** | `docs/measurements/YYYY-MM-DD_*.md` | 仕様書 §7.1、README の主な仕様 |
| **基板の取付姿勢・傾斜の定義** | `firmware/src/tilt_lsm6dsl.c`、`Kconfig` の `SNOWGAUGE_SENSOR_AXIS`、`docs/coordinate_system.md` と `docs/assets/figures/gen_coordinate_system.py`（図を再生成） | record_format.md、05_data.md、02_assembly.md、仕様書 §4.5 |
| **設計判断の変更** | 仕様書（版を上げ、§14 改版履歴に 1 行） | CLAUDE.md の決定事項 |

原則: 同じ事実を 2 か所に書かない。書く場合は片方を「正」と決めてもう片方からリンクする。

## GitHub Pages の更新

`main` の `docs/` を GitHub Pages が Jekyll で公開します。手順書・技術資料・検証記録の本文はこのディレクトリの Markdown で管理し、生成後の HTML はコミットしません。

1. 記事を増やすときは、既存記事と同じく冒頭の `---` で囲んだ部分に `layout: guide` を設定し、`_data/manual.yml` の該当分類にファイル名と表示名を追加します。並び順が目次と前後のリンクに使われます。検索対象はこの一覧の各記事の本文と見出しです。
2. 記事間は相対パスの `.md` リンクにします。`docs/` の外にある設計仕様書・基板・ファーム資料は GitHub の URL を使います。見出しを変更したら `index.html` の現地手順のリンクも確認します。仕様書の改版時は開発用資料のリンクを更新します。
3. 共通部分は `_layouts/`、`_includes/`、`assets/manual/`、検索索引は `search.json` にあります。現地アプリの `app/` と配線図の生成 HTML は独立して配信します。
4. 公開後はスマホ幅でも各章、章内の目次、検索結果、配布物とアプリのリンクを確認します。圏外で参照する手順は、出発前に「印刷」から PDF として保存してください。
