import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/index.js";
import { AppHttpError } from "../http/errors.js";

export async function consumeChatTurnHourQuota(
  userId: string,
  limit: number,
  tx: DbOrTx,
): Promise<void> {
  const result = await tx.execute<{ admitted: boolean; retry_after_seconds: number }>(sql`
    WITH admission AS (
      INSERT INTO user_chat_hour_quota (user_id, window_start, turn_count)
      VALUES (${userId}, date_trunc('hour', statement_timestamp(), 'UTC'), 1)
      ON CONFLICT (user_id) DO UPDATE SET
        window_start = GREATEST(user_chat_hour_quota.window_start, EXCLUDED.window_start),
        turn_count = CASE
          WHEN user_chat_hour_quota.window_start < EXCLUDED.window_start THEN 1
          ELSE user_chat_hour_quota.turn_count + 1
        END
      WHERE user_chat_hour_quota.window_start < EXCLUDED.window_start
        OR user_chat_hour_quota.turn_count < ${limit}
      RETURNING 1
    )
    SELECT
      EXISTS (SELECT 1 FROM admission) AS admitted,
      GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (
          date_trunc('hour', statement_timestamp(), 'UTC') + interval '1 hour' - clock_timestamp()
        )))
      )::int AS retry_after_seconds
  `);

  const admission = result.rows[0];
  if (!admission?.admitted) {
    throw new AppHttpError(
      429,
      "CHAT_QUOTA_EXCEEDED",
      "Hourly chat limit reached. Try again when the next UTC hour starts.",
      undefined,
      admission?.retry_after_seconds ?? 1,
    );
  }
}
