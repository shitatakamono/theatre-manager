# 折込日と郵送必着日の連動

## 実装範囲

折込管理に独立した折込日を追加しました。従来の「折込・受渡日時」の文章は日時の補足として保ち、「到着指定・補足」は「補足」と表示します。日時と補足の文章は既存フィールドに保存します。

| 保存先 | 内容 |
| --- | --- |
| `insertion.insertionDate` | 年月日を `YYYY-MM-DD` で保存します。明示的な空文字は日付を消した状態です。 |
| `insertion.shipping.arrivalMode` | `auto` または `manual`。旧データで未登録かつ必着日が入力済みの場合は手動です。 |
| `insertion.shipping.arrivalDate` | 保存時に自動連動または手動設定で確定した必着日です。 |
| `insertion.shipping.arrivalWindow` | `none`、`morning`、`14-16`、`16-18`、`18-20`、`19-21`、`custom`。未登録は時間指定なしです。 |
| `insertion.shipping.arrivalWindowText` | 自由入力時のみ保存します。前後の空白を除いて1〜100文字です。 |

郵送を選ぶと必着日は自動連動を初期値とします。必着日の手入力で手動に切り替わり、チェックを戻すと折込日と一致します。自動連動中に折込日を消すと有効な必着日・期限が未設定になります。手動発送期限は保持します。必着日が戻ると適用されます。手動期限が必着日より後になる場合は、既存の制約に従って入力の見直しが必要です。郵送以外に変更しても、郵送設定と補足を保存し、発送判定から除外します。郵送に戻すと保存済みの設定を再利用します。

編集・一覧・通知で `effectivePostalShipping` と `shippingDeadline` を共有します。所要日数3日・余裕1日は従来どおりです。暦日を使い、祝日や到着時間帯では補正しません。例として折込日が2027年3月7日で既定日数なら、最終発送期限は3月3日です。

## 旧データと通知

独立した折込日が存在しない場合、従来の「折込・受渡日時」が `YYYY-MM-DD` または `YYYY年M月D日` だけの場合に既存日付として読み取ります。年省略や日時の文章はそのまま表示し、利用者が折込日欄を入力すると連動できます。郵送の「補足」は解析しません。日付解釈ができる旧データは編集・一覧で期限を表示し、明示的な保存で自動連動が記録されるまで発送期限アラートの対象から除外します。既存データの一括更新は不要です。

既存アラートの時刻、通知先、判定日、再送・重複防止を使います。発送済み・中止・完了・郵送以外・有効な必着日や期限がない記録は対象外です。自動連動の発送では終了済みの他団体公演も対象外とし、既存の手動通知判定は維持します。指定がある場合は既存本文に折込日と到着時間帯を添えます。20時変更通知では折込日、必着日、時間帯、所要日数、余裕日数、最終発送期限を同一レコードの差分に含めます。モードだけの変更では通知しません。旧形式のイベントに存在しない新項目は、そのイベントと集約された場合に差分の比較を省きます。既存の通知有効化設定、資格判定、スケジューラーは今回の変更対象に含みません。

2026年12月15日（日本時間）の本番Firestore読み取り専用調査は1公演・郵送3件でした。必着日が未入力の3件は、従来の日時記述から安全に日付を確定できませんでした。新たな期限算出0件、追加アラート0件、補完による期限超過0件、追加LINE送信見込み0通です。今後の保存で対象が増えた場合、既存の公演・受信者・日ごとのまとめ枠に入ります。新たな送信となるときだけLINEの通数を消費します。別途のサービス費用は発生しません。

## 変更ファイル

- 画面 `app/projects/[projectId]/external-performances/page.tsx`、`InsertionShipping.tsx`、`external-performances.module.css`
- 保存・計算 `lib/external-performances.ts`、`lib/insertion-shipping.ts`、`firestore.rules`
- 通知 `lib/server/insertion-shipping-alert.ts`、`lib/server/project-line-change-events.ts`、`lib/server/project-line-change-summary.ts`
- テスト `tests/external-performances.test.mjs`、`tests/external-performances.integration.test.mjs`、`tests/firestore.rules.test.mjs`、`tests/insertion-shipping.test.mjs`、`tests/insertion-shipping.integration.test.mjs`
- 監査資料 この文書、[390px幅の確認画像](./insertion-shipping-mobile.png)

## 検証

| 検証 | 実行結果 |
| --- | --- |
| `npm run test:unit` | 607件成功 |
| `node --no-warnings --test tests/project-line-change.test.mjs` | 9件成功 |
| Firestore Rules・折込管理・発送アラート・20時通知の結合テスト（ローカルエミュレーター） | 169件成功。外部送信関数はモック |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false`、`npm run lint` | 成功 |
| `npm run build`、`npm --prefix functions run build` | ローカルビルド成功 |
| スマートフォン相当の390px幅（モックデータ） | 日付の追加・変更・削除、手動保持、自動連動への復帰、7選択肢、自由入力の表示切替、横方向のはみ出しなしを確認 |

主要テストは `auto arrival follows postal insertion dates, including adding and clearing a date`、`arrival window options, free-form validation and calendar-day deadline use the same saved data`、`round-trips auto arrival and custom time, then preserves manual dates across method switches`、`automatic arrivals are sent once with their time window and legacy preview-only cases stay silent`、`20:00 summarizes linked dates, window and day counts in one row and ignores mode alone` です。実配信と認証済み本番画面での操作は未実施です。

## 反映とロールバック

1. 承認後に本番Rules・現行Functionsを確認し、読み取り専用の件数調査を再実施します。
2. Rulesを先に反映し、新しいフィールドを安全に保存できるようにします。次に既存の `retryRehearsalLineReminders`（発送アラートの実行元）、`onInsertionInformationChanged`（20時変更通知の記録元）、`sendDailyProjectLineChanges` と `retryDailyProjectLineChanges`（集約・送信元）の4関数を更新します。既存の環境変数とLINEシークレットを維持します。最後にGitHub mainへの反映とアプリの切り替えを確認します。
3. UIの表示・保存、発送アラートのログ、送信結果を確認します。ユーザーの保存を伴わない一括補完は行いません。

本番の緊急復旧では、対象関数を前の版に戻せます。旧版の画面は新しいフィールドを含む文書の編集に対応しないため、ユーザーが新形式で保存したあとはRulesの互換性を残し、画面・保存は新フィールドを保持した修正版で復旧します。未反映または新形式の保存がない場合は、今回の変更を戻してアプリ・対象関数・Rulesを従来版へ反映できます。
