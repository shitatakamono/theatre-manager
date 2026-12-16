# 折込管理・週間予定通知の実装と検証

## 実装とデータ互換性

- 持込作業ありに限り、任意の作業者を `insertion.workers` に1行・最大200文字で保存する。複数名を自由に入力できる。空欄・空白文字のみはフィールドを保存せず、未完了時は一覧・編集画面・予定通知で警告する。変更・削除は既存の20時変更通知で「作業者」として集約する。作業者の名前でLINEの宛先を解決する処理はない。
- 必着日は既存の `shipping.arrivalMode` を使用する。`auto` は仮設定、`manual` と日付付きの旧データは確定済み。日付の手入力または確認ボタンで確定し、専用ボタンで折込日に再連動する。日付を空にした場合も仮設定に戻る。発送期限の暦日計算、手動期限および到着時間帯を継承する。
- 郵送は発送日を保存した時点で完了にする。取消済みは取消を維持する。持込は既存の「完了」操作を使う。発送済み・完了・取消は予定・直前通知・期限超過の警告から外れる。持込超過の警告は画面で表示する。
- 旧データの一括書き換えは不要。旧アプリで作業者フィールドを丸ごと落とす更新を既存の `insertionEditRevision` で保護する。新アプリから明示的に削除できる。旧データの読取り時だけ算出した仮の発送期限は、保存されるまで新旧とも発送通知に使わない。
- 既存の公演別通知設定、LINE連携、20時の折込変更・出欠変更の有効化設定を使用する。設定や権限の追加付与は行わない。

## 通知の判定と配信

- 日曜20時に翌月曜から翌日曜を集約し、毎日20時に3日前・前日を通知する。持込は折込日、郵送は最終発送期限で判定する。日曜に両方該当する案件は1行、同一公演・受信者・日につき1通。通知日を逃した案件は2日前・当日の次回枠で補完する。同一期限について直前日に受付済みまたは受付不明の記録があるときは補完を抑止する。
- 既存の郵送通知を有効にした公演で、選ばれた受信者のうち、公演のスタッフ役割「制作」に紐づく現在の有効な公演メンバーかつLINE連携済みの人だけに新通知を送る。発送当日・翌日の午前9時の通知は同じ宛先設定で継続し、有効化後は従来の3日前・前日分を朝枠から外す。郵送当日の朝枠で受付済みまたは受付不明となった案件は同日夜に補完しない。
- 既存の20時処理と10分ごとの再試行を再利用する。既存の `lineNotificationDeliveries` に通知種別 `insertion_plan` で記録し、既存の貸出ロック、本文と宛先のハッシュ、LINEリトライキーを使う。受付不明かつ内容が変わった場合は再送を抑止する。明示的に受付拒否された場合は、元の案件から現在も有効なものに絞って再送できる。受付成功はLINE APIの受付を示す。
- 20時から1時間の送信枠、最大3回という既存発送通知の制限を使用する。枠外の案件を重ねて再送しない。翌日に期限条件を満たす場合は補完判定の対象となる。案件が多い場合は4,800文字を目安に省略件数と一覧へのリンクを付ける。

## 変更ファイル

| ファイル | 目的 |
|---|---|
| `app/projects/[projectId]/external-performances/page.tsx` | 作業者入力・一覧表示・持込超過 |
| `app/projects/[projectId]/external-performances/InsertionShipping.tsx` | 仮設定と確定の操作・通知設定の案内 |
| `app/projects/[projectId]/external-performances/external-performances.module.css` | スマートフォンでのボタンと表示 |
| `lib/external-performances.ts`、`lib/external-performance-store.ts` | 保存、完了判定、旧画面との互換性 |
| `lib/insertion-plans.ts`、`lib/server/insertion-shipping-alert.ts` | 週間対象、補完、集約、受信者再確認と送信管理 |
| `lib/server/project-line-change-events.ts`、`lib/server/project-line-change-summary.ts` | 作業者を既存変更通知に追加 |
| `functions/src/index.ts` | 既存20時枠・再試行への接続 |
| `firestore.rules` | 作業者の型・長さ・用途の検証と既存の編集保護 |
| `package.json`、`tests/insertion-plans.test.mjs`、`tests/insertion-shipping.test.mjs` | 単体テスト |
| `tests/insertion-shipping.integration.test.mjs`、`tests/external-performances.integration.test.mjs`、`tests/firestore.rules.test.mjs` | モック配信・保存・Rulesの統合テスト |
| `docs/insertion-plans.md` | 実装判断・運用手順・検証記録 |

## 運用と費用

2026-12-16に本番LINE APIの枠と使用量を読み取り専用で確認。月間上限200通、消費22通、残り178通。APIによる回答は上限種別と通数で、契約プランの表示名は未確認。本番の折込・出欠変更通知用Functionsで `PROJECT_LINE_CHANGES_ACTIVE_FROM` が空または未設定であること、対象の既存スケジュール関数に今回の有効化設定が入っていないことを確認した。今回機能による追加送信は0通。運用開始後、週次枠の最大は1受信者・公演につき月4〜5通で、同日リマインドと合算する。単発の持込案件では最大3日分（週間予定、3日前、前日）を目安とする。例えば1公演・制作担当2名に毎週1案件があり、毎回別日に3枠を使うと、4週で24通。既存の郵送3日前・前日は夜枠に移るため、その分は純増に含まれない。全日対象が続く最悪ケースは月28〜31通／受信者／公演。実績データによる対象件数集計は未実施。

追加Scheduler、Eventarcトリガー、Firestoreインデックス、新規有料サービスは0。運用開始後は送信時間帯に対象公演・メンバー・設定・折込情報・前日および朝の配信履歴の読取りが増え、各配信の確保と結果書き込みが増える。無効時は夜枠の追加Firestore照会は行わない。実際の費用は対象件数・受信者数・月次送信数による。 [LINE メッセージ通数の上限と消費状況](https://developers.line.biz/ja/reference/messaging-api/nojs/) [LINEのリトライ仕様](https://developers.line.biz/ja/docs/messaging-api/retrying-api-request/)

## 反映・ロールバック

1. オーナー承認後、最新 `origin/main` と反映対象のコミットを照合する。 `INSERTION_PLANS_ACTIVE_FROM` は未設定または空にして、既存設定を保ったまま Rules → Functions → アプリの順で反映する。対象Functionsは `retryRehearsalLineReminders`、`sendEveningRehearsalChangeLineNotifications`、`onInsertionInformationChanged`。
2. 実送信を伴わない画面・Functionsログ・設定の確認を行う。運用開始は別途承認を受け、営業日を含め指定した日の09時以前のタイムゾーン付き時刻を両スケジュール関数に同じ値で設定する。その日の09時までに開始時刻が到来していない場合は翌日から切り替わる。 `PROJECT_LINE_CHANGES_ACTIVE_FROM` は既存値を維持する。
3. 停止時は `INSERTION_PLANS_ACTIVE_FROM` を空に戻す。従来の朝通知に戻す作業は、同じ案件への通知を避けるため夜枠送信の有無を配信履歴で確認し、切替時刻を選ぶ。アプリを戻す場合も新Rulesを保持する。旧Rulesを戻すと保存済み作業者を含む更新が拒否される。旧アプリは作業者付き案件を編集すると保存が拒否される場合があるため、該当案件は新アプリを再反映して編集する。配信履歴・作業者データは削除不要。

## 検証

- 単体テスト `npm run test:unit` 612件、`npm run test:project-line-change` 9件。
- 型チェック、ESLint、Next.js標準ビルド（16.4.6）、Functionsビルドを実施した。
- Firestoreエミュレーターは174件成功、失敗0件。テストプロセスは終了コード0を返した。Firebase CLIのラッパーはエミュレーター停止後に終了コード2を返した。折込CRUD、競合保護、Rules、週間集約と重複起動、再試行前の完了、朝・夜の二重通知抑止、既存の変更通知・出欠の境界を確認した。主なテスト名は `Sunday 20:00 bundles weekly plus reminders only for current configured production and deduplicates concurrent runs`、`evening retries reuse the request and stop if the carry-in is completed before retry`、`cutover keeps morning due and overdue but avoids advance and same-day duplicates`。
- 作業者の保存・再読込・旧画面保護のテストは `round-trips workers and protects them from legacy writes that omit the field`、過去形式の変更イベントとの集約は `worker input is optional, trimmed, round trips multiple names and updates the 20:00 digest`。
- Chromeの390px幅のローカル画面で横はみ出しがないことを確認した。作業者欄・空欄警告・仮設定・確定・解除を確認した。画像は架空データで取得した。実端末・本番ログイン済みUI・実LINE送信は未実施。
- 本番反映・既存データ一括更新・通知有効化・実LINE送信を伴う操作は今回の実装作業に含まれない。

## 週間通知見本

```text
【今週のチラシ折込予定】
春の自主公演
3/1(月)〜3/7(日)
直前リマインドも含みます
対象：3件

■ 3/3(水) 発送期限（郵送）・3日後
A劇団／春公演
枚数：150枚
必着日：3月7日（日） 午前中（仮設定）

■ 3/6(土) 持ち込み
B劇団／春公演
枚数：200枚
作業者：田中、西村

■ 3/7(日) 持ち込み
C劇団／春公演
枚数：100枚
⚠ 作業者未設定

準備・対応状況をご確認ください。
https://example.test/projects/sample/external-performances
```
