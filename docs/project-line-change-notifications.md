# 公演別 LINE 定時変更通知

## 公演での設定

公演情報の「LINE通知設定」から、オーナーが折り込み情報変更と稽古区分ごとの出欠変更の通知先を設定します。チェックをすべて外して保存すると、その通知または区分の配信が止まります。「初期設定に戻す」は保存時に反映します。担当者のうち LINE を連携していない人には「LINE未連携」と表示します。

初期値は折り込みがオーナー・制作、出欠がオーナー・制作・演出です。制作・演出の初期値は既存のスタッフ役職名を照合します。実際の担当の名前が別の表記なら、その役職を設定欄で明示的に選べます。殺陣師、日本舞踊指導者などは公演情報のスタッフに登録した役職から選べます。役職の明示指定は役職 ID と関係者 ID で解決するため、表示名を変更しても設定が続きます。既存の旧式クレジットに関係者 ID がない場合は、公演情報で担当者を関係者に紐づけると送信対象にできます。名前の一致による個人の紐づけは誤送信防止のため使用しません。

送信時はプロジェクトのメンバー一覧とメンバー文書、スタッフの有効な関係者とアカウントの紐づけ、LINE 連携の正引き・逆引きを確認します。複数役職に該当しても、各公演・日・種別についてアカウントごとに一つの Push を送ります。設定 API は Firebase ID トークンと対象公演のオーナー権限を検証します。設定で閲覧・編集権限は変わりません。

## 稽古区分と変更の扱い

既存の稽古は一予定一種別、出欠は参加者×日本時間の日付で保存されます。通知は出欠の保存時点の稽古と関係者の参加対象を照合します。スタッフの任意参加と、既存の参加区分に対応表がない追加区分では、その日の出欠が及ぶ予定を対象にします。複数区分データを受け取った場合は、既知の参加対象区分で絞り込み、照合可能な区分が一つもない追加区分だけの予定では対象を統合します。既存の登録画面は一予定一種別です。

既定の種別は既存の種別 ID を使います。「その他」の自由入力名は公演内の登録済み稽古から取得するため、歌唱などの区分を追加すると設定欄に現れます。自由入力には独立した区分 ID がないため、同じ入力名は同じ設定を共有し、名前を変更した場合は別区分として初期値になります。最後の該当予定がなくなった区分は設定画面から外れます。保存済みイベントは変更時点の表示と対象区分で処理します。

終了時刻が設定されている稽古は変更時に終了していれば対象外です。終了時刻がない場合は開始時刻を使います。変更後に稽古が終了しても通知対象に残ります。Firestore の変更時点のスナップショットで判定します。トリガーが55分以上遅れた場合や、元の稽古区分・参加範囲を解決できない場合は、イベントを `contextUnavailable` として記録し、同じ対象・同じ集約期間の出欠変更を配信対象から外します。現在の稽古区分で補うと別の担当へ通知するおそれがあるためです。日次ログとバッチの `unresolvedAttendanceEvents` で対象件数を確認できます。欠席理由や出欠の公開備考は履歴・本文に含めません。折り込みの郵送先住所・宛名・折込メモは変更の有無を記録・表示します。

## Firestore と時刻

| コレクション | 用途 |
| --- | --- |
| `projectLineChangeSettings/{projectId}` | 折り込みの選択と、種別 ID ごとの出欠の選択。折り込みの `null` または出欠のキー欠落は初期値、空配列は配信停止。 |
| `projectLineChangeEvents/{hash}` | Firestore のイベント ID、対象、公演、種別、登録・更新・削除、変更元と受領の時刻、差分に必要な値、該当稽古または `contextUnavailable`。 |
| `projectLineChangeBatches/{hash}` | 公演・種別・20時境界単位で、イベント数・集約後件数・通知先数を管理。 |
| `projectLineChangeDeliveries/{hash}` | バッチ・受信者単位の配信状態と試行回数、リース、LINE 再試行キー。送信確定後や対象外確定後には本文を消去。 |
| `projectLineChangeControl/daily` | 処理済みの日次境界。 |

5コレクションはクライアントからの読み書きを拒否します。Events は配信ジョブとバッチ確定後、Deliveries は受付・失敗・対象外などの終了状態が確定したときに `expiresAt` を設定し、そこから30日を目安に削除します。未処理イベント・送信待ち・再試行中はTTLの対象外です。バッチの完了マーカーには個人識別子と通知本文を保存せず、TTLを設定しません。処理済み境界の更新直前に停止し、後日送信済み履歴がTTL削除された場合も、マーカーが同じバッチの再作成を防ぎます。削除対象のコレクションは通知トリガーの監視パスの外にあります。出欠の削除は現行の編集者権限と、本人入力の所属・関係者・変更期限に従います。[Firestore TTL の仕様](https://firebase.google.com/docs/firestore/ttl)

`sendDailyProjectLineChanges` は毎日20:00 JST、`retryDailyProjectLineChanges` は10分間隔です。両者は同じ処理を使用します。対象期間は前回境界を含み当日20時を含まない期間です。日次処理はスケジューラーの実行予定時刻で境界を決めます。Trigger のサーバー受領時刻で窓を閉じるため、保存は20時より前でもトリガーが境界後に届いた場合は翌日の対象です。イベント順序と集約には元の変更日時を使います。日をまたいで届いた変更は、それぞれの受領期間で集約されます。停止から復旧すると、保持した処理済み境界から1回の実行につき最大7日分を時系列に準備します。停止期間が30日を超えても保留中のイベントは残ります。次の定時・再試行実行も残りの期間を処理するため、未送信分はまとめて配信され得ます。日時を過去に設定し直したり、処理済み境界やバッチマーカーを手動削除したりすると、重複防止や保持の前提が崩れます。

送信前の資格確認で対象外になった場合はスキップします。送信を開始したバッチは本文と宛先を固定するため、設定変更で本文の一部が対象外になった場合はその受信者への再送全体を抑止します。初回を含め最大4回、再試行は10分・30分・60分後を目安とし、初回試行から18時間で打ち切ります。LINE で受付済みの再試行キーの 409 は受付済みに含めます。月間枠の不足、認証・リクエストのエラーは自動再試行を停止します。HTTP 受付、端末への到達、既読は別です。

## 利用量と本番反映

変更日の公演・種別・受信者ごとに最大1 Push を追加します。各月の増加数は、折り込みと出欠それぞれについて、日ごとの通知対象人数を合計して見積もります。Push は受信者数で課金枠を消費します。1件のテキストは目安を4,900文字とし、残りの変更件数と該当画面へのリンクを表示します。Push の公式上限は1リクエスト5メッセージ、テキスト1件5,000文字、レート上限は2,000リクエスト/秒です。本実装の処理は1回250件、同時8件を上限とします。LINEの現契約、残枠、実際の追加費用は、管理画面または quota と consumption API で別途確認が必要です。[Messaging API リファレンス](https://developers.line.biz/en/reference/messaging-api/#send-push-message) · [料金とカウント方法](https://developers.line.biz/en/docs/messaging-api/pricing/) · [再試行キー](https://developers.line.biz/en/docs/messaging-api/retrying-api-request/) · [429 の原因判別](https://developers.line.biz/en/docs/messaging-api/handling-http-429-errors/)

定時処理はイベント時刻範囲を読み、変更のない公演や全出欠表の走査は行いません。30日月では定時30回と再試行4,320回で、Functions 起動は月約4,350回です。有効化後の待機時は境界文書と送信待ちクエリだけで、月約8,700読み取り相当が概算の下限です。日次範囲クエリ、トリガーの重複確認、出欠の時点参照、公演・所属・LINE連携の照合が利用件数に応じて加わります。処理済み変更イベントは各2書き込み（記録・TTL付与）、公演・期間・種別ごとにバッチ1書き込み、初回受付となる配信は通常4書き込み（作成・リース・試行・結果）です。再試行とTTL削除は別途発生します。例えば有効な受信者3名に対し、両種別とも月10日に変更があれば1公演で追加60通が見込みです。実測値は未取得です。[Firestore 料金](https://cloud.google.com/firestore/pricing)

追加する Cloud Scheduler は2ジョブです。請求先アカウントの月3ジョブ無料枠が余っている場合は差し引かれ、両方が課金対象なら31日あたり最大US$0.20です。停止中もジョブは課金枠に数えられます。Functions・Firestore の費用と請求先アカウントの無料枠使用状況は別途確認します。[Cloud Scheduler 料金](https://cloud.google.com/scheduler/pricing)

1. オーナー承認後、対象プロジェクト、Functions に設定した LINE チャネル、公開アプリの URL を確認します。残枠は LINE Official Account Manager、または読み取り専用の `GET /v2/bot/message/quota` と `GET /v2/bot/message/quota/consumption` で確認します。`limited` の場合は上限から使用済み通数を引き、既存通知分と今回の増分を差し引けるかを判断します。契約残枠の実数は未確認です。
2. 空の `PROJECT_LINE_CHANGES_ACTIVE_FROM` で新しいトリガーと定時処理をデプロイし、スケジューラーの JST 設定と、Firestore ルールおよび TTL の適用を確認します。監査前の版を同じ環境で先行有効化していた場合は、保留文書に既存の `expiresAt` が残っていないことと、バッチの旧TTLが有効になっていないことを確認してから再開します。アプリ側の API と設定欄も反映します。空の間はスケジューラーを起動しても記録・送信処理に入りません。検証用の疑似変更はエミュレーターのモック送信で行います。
3. オーナーが開始を承認した日時を Functions のパラメータ `PROJECT_LINE_CHANGES_ACTIVE_FROM` にタイムゾーン付き ISO 8601 で設定します。例は `2026-12-20T19:00:00+09:00` です。有効化より前のイベントは処理しません。
4. 初回20時には `projectLineChangeControl/daily.lastCutoff` が当日20時になったことを確認し、ログ `project_line_change_notifications` の準備エラー・処理エラー・未解決出欠を確認します。バッチの件数と公演・種別を、受信者別結果の `accepted`、`skipped`、`retry`、`failed` と照合し、一部の受信者だけが再試行されることを確認します。受付状態はLINE端末への到達・既読とは区別します。

配信だけを止め、未処理分を保持して復旧する場合は、新設したスケジューラー2件を一時停止します。既に実行中の処理が終了したことをFunctionsログで確認します。トリガーと有効化設定を維持すると停止中の変更を記録できます。再開前に、未処理期間・受信者数・LINE残枠を確認し、滞留分の配信可否をオーナーが判断してから両ジョブを再開します。再送期限を超えた受付不明の配信は自動配信されません。変更記録も停止する場合は `PROJECT_LINE_CHANGES_ACTIVE_FROM` を空に戻します。機能全体を戻す場合は機能および監査修正のコミットを revert してアプリ・Functions・ルールを再反映します。出欠取り消し済みのデータはコードを戻しても復元されないため、必要時はバックアップまたは履歴を確認します。過去に受付済みの LINE 送信は取り消せません。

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

初回実装時にモック認証と設定 API を使って設定コンポーネントを描画した[確認画像](./project-line-change-preview/settings.png)と、集約・整形関数から生成した[通知本文の確認画像](./project-line-change-preview/messages.png)があります。結合テストの送信関数はモックです。Firestore エミュレーターで変更前後のスナップショット、日時境界、並行処理、受信者単位の再送・資格確認を検証します。本番の実送信、契約枠、Cloud Scheduler の実運用時刻と Eventarc 実配送は本番承認後の確認項目です。
