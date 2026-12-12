# 公演別 LINE 定時変更通知

## 公演での設定

公演情報の「LINE通知設定」から、オーナーが折り込み情報変更と稽古区分ごとの出欠変更の通知先を設定します。チェックをすべて外して保存すると、その通知または区分の配信が止まります。「初期設定に戻す」は保存時に反映します。担当者のうち LINE を連携していない人には「LINE未連携」と表示します。

初期値は折り込みがオーナー・制作、出欠がオーナー・制作・演出です。制作・演出の初期値は既存のスタッフ役職名を照合します。実際の担当の名前が別の表記なら、その役職を設定欄で明示的に選べます。殺陣師、日本舞踊指導者などは公演情報のスタッフに登録した役職から選べます。役職の明示指定は役職 ID と関係者 ID で解決するため、表示名を変更しても設定が続きます。既存の旧式クレジットに関係者 ID がない場合は、公演情報で担当者を関係者に紐づけると送信対象にできます。名前の一致による個人の紐づけは誤送信防止のため使用しません。

送信時はプロジェクトのメンバー一覧とメンバー文書、スタッフの有効な関係者とアカウントの紐づけ、LINE 連携の正引き・逆引きを確認します。複数役職に該当しても、各公演・日・種別についてアカウントごとに一つの Push を送ります。設定 API は Firebase ID トークンと対象公演のオーナー権限を検証します。設定で閲覧・編集権限は変わりません。

## 稽古区分と変更の扱い

既存の稽古は一予定一種別、出欠は参加者×日本時間の日付で保存されます。通知は出欠の保存時点の稽古と関係者の参加対象を照合します。スタッフの任意参加と、既存の参加区分に対応表がない追加区分では、その日の出欠が及ぶ予定を対象にします。複数区分データを受け取った場合は、既知の参加対象区分で絞り込み、照合可能な区分が一つもない追加区分だけの予定では対象を統合します。既存の登録画面は一予定一種別です。

既定の種別は既存の種別 ID を使います。「その他」の自由入力名は公演内の登録済み稽古から取得するため、歌唱などの区分を追加すると設定欄に現れます。自由入力には独立した区分 ID がないため、同じ入力名は同じ設定を共有し、名前を変更した場合は別区分として初期値になります。最後の該当予定がなくなった区分は設定画面から外れます。保存済みイベントは変更時点の表示と対象区分で処理します。

終了時刻が設定されている稽古は変更時に終了していれば対象外です。終了時刻がない場合は開始時刻を使います。変更後に稽古が終了しても通知対象に残ります。通常は Firestore の変更時点のスナップショットで判定します。トリガーが55分以上遅れた場合は、現在の稽古・関係者データと元の変更時刻を使うため、その間に削除・編集された予定や参加資格を完全には復元できません。欠席理由や出欠の公開備考は履歴・本文に含めません。折り込みの郵送先住所・宛名・折込メモは変更の有無を記録・表示します。

## Firestore と時刻

| コレクション | 用途 |
| --- | --- |
| `projectLineChangeSettings/{projectId}` | 折り込みの選択と、種別 ID ごとの出欠の選択。折り込みの `null` または出欠のキー欠落は初期値、空配列は配信停止。 |
| `projectLineChangeEvents/{hash}` | Firestore のイベント ID、対象、公演、種別、登録・更新・削除、変更元と受領の時刻、差分に必要な値、該当稽古。 |
| `projectLineChangeBatches/{hash}` | 公演・種別・20時境界単位で、イベント数・集約後件数・通知先数を管理。 |
| `projectLineChangeDeliveries/{hash}` | バッチ・受信者単位の配信状態と試行回数、リース、LINE 再試行キー。送信確定後や対象外確定後には本文を消去。 |
| `projectLineChangeControl/daily` | 処理済みの日次境界。 |

5コレクションはクライアントからの読み書きを拒否します。Events・Batches・Deliveries は `expiresAt` による30日を目安とした TTL を設定します。TTL 削除は非同期です。設定・処理済み境界には TTL を設定しません。出欠の削除は現行の編集者権限と、本人入力の所属・関係者・変更期限に従います。

`sendDailyProjectLineChanges` は毎日20:00 JST、`retryDailyProjectLineChanges` は10分間隔です。両者は同じ処理を使用します。対象期間は前回境界を含み当日20時を含まない期間です。日次処理はスケジューラーの実行予定時刻で境界を決めます。Trigger のサーバー受領時刻で窓を閉じるため、保存は20時より前でもトリガーが境界後に届いた場合は翌日の対象です。イベント順序と集約には元の変更日時を使います。日をまたいで届いた変更は、それぞれの受領期間で集約されます。

送信前の資格確認で対象外になった場合はスキップします。送信を開始したバッチは本文と宛先を固定するため、設定変更で本文の一部が対象外になった場合はその受信者への再送全体を抑止します。初回を含め最大4回、再試行は10分・30分・60分後を目安とし、初回試行から18時間で打ち切ります。LINE で受付済みの再試行キーの 409 は受付済みに含めます。月間枠の不足、認証・リクエストのエラーは自動再試行を停止します。HTTP 受付、端末への到達、既読は別です。

## 利用量と本番反映

変更日の公演・種別・受信者ごとに最大1 Push を追加します。各月の増加数は、折り込みと出欠それぞれについて、日ごとの通知対象人数を合計して見積もります。Push は受信者数で課金枠を消費します。1件のテキストは目安を4,900文字とし、残りの変更件数と該当画面へのリンクを表示します。Push の公式上限は1リクエスト5メッセージ、テキスト1件5,000文字、レート上限は2,000リクエスト/秒です。本実装の処理は1回250件、同時8件を上限とします。LINEの現契約、残枠、実際の追加費用は、管理画面または quota と consumption API で別途確認が必要です。[Messaging API リファレンス](https://developers.line.biz/en/reference/messaging-api/#send-push-message) · [料金とカウント方法](https://developers.line.biz/en/docs/messaging-api/pricing/) · [再試行キー](https://developers.line.biz/en/docs/messaging-api/retrying-api-request/) · [429 の原因判別](https://developers.line.biz/en/docs/messaging-api/handling-http-429-errors/)

定時処理はイベント時刻範囲を読み、変更のない公演や全出欠表の走査は行いません。追加費用は、変更の記録、変更公演の担当・権限照合、受信者ごとの履歴と再試行、スケジューラー2件、TTLの削除処理が中心です。実際の単価と総額は現契約および実測件数に依存します。

1. オーナー承認後、対象プロジェクトの LINE 月間残枠、Functions の既存 `LINE_CHANNEL_ACCESS_TOKEN`、公開アプリの URL を確認します。
2. 空の `PROJECT_LINE_CHANGES_ACTIVE_FROM` で新しいトリガーと定時処理をデプロイし、スケジューラーの JST 設定と、Firestore ルールおよび TTL の適用を確認します。アプリ側の API と設定欄も反映します。
3. オーナー承認済みの有効化予定日時を Functions のパラメータ `PROJECT_LINE_CHANGES_ACTIVE_FROM` にタイムゾーン付き ISO 8601 で設定します。例は `2026-12-20T19:00:00+09:00` です。空の間は変更記録と送信の両方が停止します。有効化前のイベントは処理しません。
4. 初回20時の集約と件数を Functions の `project_line_change_notifications` と専用コレクションで確認します。期限切れ、失敗、スキップは専用配信文書で区別できます。

停止する場合は、新設したスケジューラー2件を一時停止し、`PROJECT_LINE_CHANGES_ACTIVE_FROM` を空に戻します。機能全体を戻す場合はこのコミットを revert してアプリ・Functions・ルールを再反映します。出欠取り消し済みのデータはコードを戻しても復元されないため、必要時はバックアップまたは履歴を確認します。過去に受付済みの LINE 送信は取り消せません。

## 変更ファイル

| 領域 | ファイル |
| --- | --- |
| 公演情報と設定 API | `app/projects/[projectId]/info/PerformanceInfoClient.tsx`、`app/projects/[projectId]/info/ProjectLineSettingsPanel.tsx`、`app/projects/[projectId]/info/project-line-settings.module.css`、`app/api/projects/[projectId]/line-notification-settings/route.ts` |
| 出欠取り消し | `app/projects/[projectId]/attendance/page.tsx`、`app/projects/[projectId]/attendance/manage/page.tsx`、`lib/attendance.ts` |
| 通知ロジック | `lib/project-line-settings.ts`、`lib/server/project-line-settings.ts`、`lib/server/project-line-change-events.ts`、`lib/server/project-line-change-summary.ts`、`lib/server/project-line-change-delivery.ts`、`lib/server/line-messaging.ts` |
| 実行設定と権限 | `functions/src/index.ts`、`firestore.rules`、`firestore.indexes.json` |
| テスト | `package.json`、`tests/project-line-change.test.mjs`、`tests/project-line-change.integration.test.mjs`、`tests/firestore.rules.test.mjs`、`tests/attendance.integration.test.mjs`、`tests/performance-people.integration.test.mjs` |
| 監査資料 | この文書、`docs/project-line-change-preview/settings.png`、`docs/project-line-change-preview/messages.png` |

## 検証コマンド

```powershell
npm run test:project-line-change
npm run test:project-line-change:integration
npm run test:rules
npm run test:conflict
npm run test:unit
npm run lint
node node_modules/typescript/bin/tsc --noEmit --incremental false
npm --prefix functions run build
npm run build
```

モック認証と設定 API を使って実際の設定コンポーネントを描画した[確認画像](./project-line-change-preview/settings.png)と、集約・整形関数から生成した[通知本文の確認画像](./project-line-change-preview/messages.png)があります。結合テストの送信関数はモックです。Firestore エミュレーターで変更前後のスナップショット、日時境界、並行処理、受信者単位の再送・資格確認を検証します。本番の実送信、契約枠、Cloud Scheduler の実運用時刻と Eventarc 実配送は本番承認後の確認項目です。
