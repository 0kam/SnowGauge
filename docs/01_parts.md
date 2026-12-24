---
layout: guide
---
# 01. 部品購入（SnowGauge 部品表 / BOM）

対象: **PCB v1.2**（TFmini Plus 版・TSD20 版共通基板）および同一トポロジの**ブレッドボード版**。
読者: 電子工作が初めての学生。型番・ファイル名は英語のままにしてあります。

> **この表が BOM の唯一の正です。**
> 設計仕様書 §6 は設計根拠の記録です。購入数量はこのページの表に従ってください。
> 電気的なつながり（どのピンに何が付くか）の正は [基板の回路とピン配置](https://github.com/0kam/SnowGauge/blob/main/pcb/README.md) です。

[^spec6]: 資料間で食い違いがある場合は pcb/README.md > docs/gen_breadboard.py の PARTS > 設計仕様書 の順に優先しています（CLAUDE.md の取り決め）。

## 1. 買い方の目安

| 作るもの | 必要な表 |
|---|---|
| ブレッドボード版（PCB が届くまでの開発用） | (a) 共通部品 + (c) ブレッドボード消耗品 |
| PCB v1.2 版（TFmini Plus） | (a) 共通部品 + (b) PCB 追加部品 |
| PCB v1.2 版（TSD20） | (a) の TFmini Plus と U2=F50 を (d) の部品に置き換え + (b) |

秋月電子は 1 パック 10 本／100 本売りの部品が多いので、「数量」欄は**回路 1 台に載る個数**、「備考」に販売単位を書いています。複数台作るときは台数を掛けてください。
注文用の CSV（同じ内容）: [01_parts.csv](01_parts.csv)

## 2. 部品表

### (a) 共通部品（1 台分）

| 記号 | 部品 | 値/型番 | 数量 | 購入先リンク | 備考 |
|---|---|---|---|---|---|
| A1 | マイコン（IMU・温度・BLE・2 MB QSPI 内蔵） | Seeed **XIAO nRF52840 Sense** | 1 | [スイッチサイエンス 8146](https://www.switch-science.com/products/8146) | ~¥3,000。展開台数 +2〜3 台の予備を推奨（仕様書 §6） |
| — | LiDAR（上位側） | Benewake **TFmini Plus** | 1 | [スイッチサイエンス 8153](https://www.switch-science.com/products/8153) | ~¥7,000〜9,000。IP65。付属ケーブル: 赤=+5V / 黒=GND / 緑=TX / 白=RX（現物の説明書で要確認） |
| U1 | 3.3 V LDO（常時 ON） | **NJU7223F33**（TO-220F, 500 mA） | 1 | [秋月 100432](https://akizukidenshi.com/catalog/g/g100432/) | ¥80。ピン並び VOUT-VIN-GND |
| U2 | 5 V LDO（測定時のみ ON） | **NJU7223F50**（TO-220F, 500 mA） | 1 | [秋月 100671](https://akizukidenshi.com/catalog/g/g100671/) | ¥50〜80。U1 と同じピン並び。TSD20 版は F33 に置き換え → (d) |
| Q1 | 高側スイッチ P-ch MOSFET | **2SJ334**（TO-220） | 1 | [秋月 102846](https://akizukidenshi.com/catalog/g/g102846/) | ¥110。ピン並び G-D-S |
| Q2 | ゲート駆動 N-ch MOSFET | **2SK4017**（TO-251） | **1** | [秋月 107597](https://akizukidenshi.com/catalog/g/g107597/) | ¥30。ピン並び G-D-S。v1.2 では Q2 の 1 個のみ（Q3 は廃止） |
| D1 | 逆接保護ショットキー | **1N5819**（40 V / 1 A） | 1 | [秋月 117244](https://akizukidenshi.com/catalog/g/g117244/) | ¥100 / 10 本入り。帯（カソード）側が VBAT |
| C1, C2, C3, C5 | セラミックコンデンサ（パスコン） | **0.1 µF** X7R 50 V | **4** | [秋月 113582](https://akizukidenshi.com/catalog/g/g113582/) | ¥100 / 10 個入り。U1・U2 の入出力に各 1 |
| C4 | バルクコンデンサ（5 V レール） | **OS-CON SEPC 470 µF / 16 V** | 1 | [秋月 108292](https://akizukidenshi.com/catalog/g/g108292/) | ~¥200。極性あり（長い足が +）。−55 ℃対応の固体高分子。PCB では φ10 mm・5 mm ピッチ |
| C6 | セラミックコンデンサ（3.3 V レール） | **10 µF**（積層セラミック、極性なし） | 1 | [秋月 102216](https://akizukidenshi.com/catalog/g/g102216/) | PCB は **5 mm リードピッチ**の足付き品（2.5 mm ピッチ品は足を広げれば可）。ブレッドボードは何でも可 |
| R1, R2 | 電池電圧の分圧 | **1 MΩ** 1/4 W カーボン | 2 | [秋月 125105](https://akizukidenshi.com/catalog/g/g125105/) | ¥120 / 100 本入り。代替: 同じ値なら 5 kΩ〜1 MΩ のどれでも（§4） |
| R3 | Q2 ゲート直列 | **10 kΩ** 1/4 W | 1 | [秋月 125103](https://akizukidenshi.com/catalog/g/g125103/) | ¥120 / 100 本入り。代替: 150 Ω〜2.2 kΩ（§4） |
| R4, R5 | Q2 ゲートプルダウン / Q1 G-S プルアップ | **100 kΩ** 1/4 W | **2** | [秋月 125104](https://akizukidenshi.com/catalog/g/g125104/) | R4・R5 の 2 本（R6 は v1.2 で廃止）。代替: 10 kΩ 可（§4） |
| R7 | UART TX 直列（保護） | **1 kΩ** 1/4 W | 1 | [秋月 125102](https://akizukidenshi.com/catalog/g/g125102/) | ¥120 / 100 本入り。代替: 1 k〜5 kΩ（§4） |
| BT | 電池 | 単3 リチウム（Energizer Ultimate Lithium **L91** = LAA4PKJP 等、Panasonic **FR6HJ/4B** など） | 4 | 家電量販店・通販 | 開放 7.2 V → 終止 4.0 V、≈21 Wh。低温・自己放電特性で最良（仕様書 §6） |
| — | 電池ボックス | 単3 ×4 直列（スナップ式）＋ スナップ（リード線付き） | 各 1 | ボックス [秋月 101972](https://akizukidenshi.com/catalog/g/g101972/)、スナップ [秋月 102662](https://akizukidenshi.com/catalog/g/g102662/) | PCB では赤線を J1 の「+」、黒線を「−」へ。ブレッドボードでは線を直接挿す |

### (b) PCB v1.2 追加部品（基板に載せる分。出典 pcb/README.md）

| 記号 | 部品 | 値/型番 | 数量 | 購入先リンク | 備考 |
|---|---|---|---|---|---|
| — | プリント基板 | SnowGauge PCB v1.2（64 × 50 mm, 2 層） | 1 | JLCPCB（[pcb/SnowGauge_v1.2_gerbers.zip](https://github.com/0kam/SnowGauge/raw/refs/heads/main/pcb/SnowGauge_v1.2_gerbers.zip) をアップロード） | 最小 5 枚。注文手順は [組み立て手順](02_assembly.md) §B |
| J1, J2 | ネジ端子台 2P | **5.08 mm ピッチ・連結型**（TB111-2 / MKDS-1,5 系） | **3** | [秋月 102333](https://akizukidenshi.com/catalog/g/g102333/) | J1 = 電池（1 個）。J2 = 2 個をスライドして連結し 4 極にする（TFmini 用） |
| A1 ソケット | ピンソケット 1×7（2.54 mm、低背） | メス 1×7 | 2 | [秋月 104285](https://akizukidenshi.com/catalog/g/g104285/) | XIAO を差し替え可能にする。基板穴 0.89 mm: 丸ピン加工品や一般的な板ピン品は可、**0.64 mm 角ピンの製品は避ける** |
| J3 | ピンヘッダ 1×4（2.54 mm） | オス 1×4 | 1 | [秋月 100167](https://akizukidenshi.com/catalog/g/g100167/)（40P を折って使う） | 予備 I2C（SCL / SDA / GND / 3V3）。使わなければ省略可 |
| H1〜H4 | M3 ネジ・スペーサ | M3（基板穴 φ3.2） | 4 | 一般的なもの（筐体に合わせて長さを選ぶ） | 四隅、穴中心間 57 × 43 mm |
| C6 | （再掲）10 µF 積セラ | **5 mm ピッチ** | 1 | [秋月 102216](https://akizukidenshi.com/catalog/g/g102216/) | (a) の C6 と同一部品。PCB 用はピッチに注意 |

### (c) ブレッドボード版の消耗品

| 記号 | 部品 | 値/型番 | 数量 | 購入先リンク | 備考 |
|---|---|---|---|---|---|
| — | ブレッドボード | **830 穴**（a〜j 行 × 63 列、上下に電源レール） | 1 | 一般的なもの | 配線図 [breadboard_guide.html](https://0kam.github.io/SnowGauge/breadboard_guide.html) はこのサイズ前提 |
| — | ジャンパワイヤ | 単線ジャンパ（各色）+ オス–オス ジャンパ数本 | 1 セット | 一般的なもの | 電源系は**短く太いもの**（TFmini 起動時ピーク 500 mA） |
| — | 電源 | 安定化電源（6.0 V、電流制限 **1 A 以上**）または (a) の電池ボックス + L91 ×4 | 1 | 一般的なもの | 開発中は安定化電源が便利。スリープ電流は電池と直列の µA 電流計で測る |
| — | TFmini 接続補助 | ピンヘッダ付きジャンパ、または線先に圧着するピン | 適量 | 一般的なもの | TFmini の線は細く抜けやすい |
| — | テスター（デジタルマルチメータ） | DC 電圧が 0.01 V 単位で読めるもの | 1 | 一般的なもの | 各 STEP の確認に必須 |

### (d) TSD20 版（廉価 LiDAR）で変わる部品

基板・配線は TFmini Plus 版と完全に同じで、**U2 を差し替えるだけ**です（センサレールが 5 V → 3.3 V になる）。

| 記号 | 部品 | 値/型番 | 数量 | 購入先リンク | 備考 |
|---|---|---|---|---|---|
| — | LiDAR（廉価側） | PONO **TSD20** | 1 | [秋月 131304](https://akizukidenshi.com/catalog/g/g131304/) | ¥2,580。8 m@100 kLux、3.3 V 駆動、UART/I2C。TFmini Plus の代わりに使う |
| U2 | 3.3 V LDO（測定時のみ ON） | **NJU7223F33**（2 個目） | 1 | [秋月 100432](https://akizukidenshi.com/catalog/g/g100432/) | NJU7223F50 の代わり。基板シルク「U2: F50=TFmini / F33=TSD20」 |

注意: TSD20 用ファームウェアは TFmini 版とは**別ビルド**です（`firmware/overlay-tsd20.conf`、BLE 名が `SG-TSD-XXXX` になる。[書き込み手順](03_firmware.md)）。TSD20 のリード線はコネクタ側で左から 白・赤・黄・緑・水色・黒 = ピン 1〜6（**赤 = 3.3 V、黄 = TX、緑 = RX、黒 = GND**、白・水色 = NC。手持ち品で確認）（[tsd20_protocol.md](tsd20_protocol.md)、ブレッドボードは [breadboard_guide_tsd20.html](https://0kam.github.io/SnowGauge/breadboard_guide_tsd20.html)）。**逆接・過電圧保護がない**ので、U2 が F33 になっていることを確認してからつなぐこと。

## 3. 概算（1 台）

- TFmini Plus 版（PCB）: 約 ¥12,000（XIAO ~¥3,000 + TFmini ~¥8,000 + その他 ~¥1,500、基板・電池は別）
- TSD20 版（PCB）: 約 ¥7,000（TFmini → TSD20 ¥2,580）
- 仕様書 §6 の概算（TFmini 構成 ~¥12,000〜14,000、TSD20 構成 ~¥8,000、いずれも電池・筐体込み）とは含める範囲が異なります。ここでは電池 L91 ×4 と基板代（JLCPCB 5 枚 + 速達送料）を含みません。

## 4. 値の代替について（手持ち部品で組むとき）

出典: docs/gen_breadboard.py（ブレッドボード配線図 §4「注意メモ」）。実際に組んで検証済みのブレッドボードは R3=150 Ω、R4=R5=10 kΩ、R1=R2=5 kΩ、R7=2.2 kΩ で動いています（docs/measurements/2026-09-03_breadboard_current.md）。

| 記号 | 公称値 | 許される代替 | 理由・条件 |
|---|---|---|---|
| R3 | 10 kΩ | **150 Ω〜2.2 kΩ**（10 kΩ も可） | R3 と R4 の分圧で Q2 のゲート電圧が **2.7 V 以上**になること。**R3 = R4 = 10 kΩ は NG**（ゲートが 1.65 V にしかならず Q2 が ON しきれない） |
| R4, R5 | 100 kΩ | **10 kΩ** 可 | R4 = Q2 のプルダウン、R5 = Q1 の G-S プルアップ。R3 を小さくしたときは上の条件を R4 と合わせて確認 |
| R1, R2 | 1 MΩ | **同じ値なら 5 kΩ〜1 MΩ のどれでも** | ファームウェアは「読み値 ×2」で電池電圧を出すので、2 本が同じ値であればよい。分圧は VBAT_SW（スイッチ後）にぶら下がるのでスリープ電流には影響しない |
| R7 | 1 kΩ | **1 k〜5 kΩ** | UART TX の直列保護（幽霊給電・短絡対策） |
| C6 | 10 µF | 4.7〜22 µF 程度の積セラ | 3.3 V レールの平滑。極性なし |
| C1, C2, C3, C5 | 0.1 µF | 変更しない | NJU7223 の入出力に指定されている値 |
| C4 | OS-CON 470 µF | 変更しない（アルミ電解は不可） | 低温で ESR が上がらないことが要件（−55 ℃対応） |

ブレッドボードで組んだ回路と PCB は同じトポロジなので、ここで動いた代替値はそのまま PCB でも使えます。ただし**最終評価（スリープ電流など）は公称値で組んだ PCB で行う**方針です。
