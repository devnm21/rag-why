import { eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "../db/index.js";
import { userChatHourQuota } from "../db/domain-schema.js";
import { AppHttpError } from "../http/errors.js";

const UTC_HOUR_START_SQL = sql`(date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;

function chatQuotaExceeded(retryAfterSeconds: number): AppHttpError {
  return new AppHttpError(
    429,
    "CHAT_QUOTA_EXCEEDED",
    "Hourly chat limit reached. Try again when the next UTC hour starts.",
    undefined,
    retryAfterSeconds,
  );
}

export async function consumeChatTurnHourQuota(
  userId: string,
  limit: number,
  tx: DbOrTx,
): Promise<void> {
  const result = await tx.execute(sql`
    WITH upsert AS (
      INSERT INTO user_chat_hour_quota (user_id, window_start, turn_count)
      VALUES (${userId}, ${UTC_HOUR_START_SQL}, 1)
      ON CONFLICT (user_id) DO UPDATE SET
        window_start = CASE
          WHEN user_chat_hour_quota.window_start IS DISTINCT FROM ${UTC_HOUR_START_SQL}
          THEN ${UTC_HOUR_START_SQL}
          ELSE user_chat_hour_quota.window_start
        END,
        turn_count = CASE
          WHEN user_chat_hour_quota.window_start IS DISTINCT FROM ${UTC_HOUR_START_SQL}
          THEN 1
          WHEN user_chat_hour_quota.turn_count < ${limit}
          THEN user_chat_hour_quota.turn_count + 1
          ELSE user_chat_hour_quota.turn_count
        END
      WHERE
        user_chat_hour_quota.window_start IS DISTINCT FROM ${UTC_HOUR_START_SQL}
        OR user_chat_hour_quota.turn_count < ${limit}
      RETURNING user_id
    )
    SELECT
      (SELECT COUNT(*)::int FROM upsert) AS admitted,
      GREATEST(
        1,
        FLOOR(
          EXTRACT(
            EPOCH FROM (
              ((date_trunc('hour', now() AT TIME ZONE 'UTC') + interval '1 hour') AT TIME ZONE 'UTC')
              - now()
            )
          )
        )
      )::int AS retry_after_seconds
  `);

  const row = result.rows[0] as { admitted: number | string; retry_after_seconds: number | string } | undefined;
  const admitted = Number(row?.admitted ?? 0);
  if (!row || admitted < 1) {
    throw chatQuotaExceeded(Number(row?.retry_after_seconds ?? 1));
  }
}

export type UserChatHourQuotaRow = {
  windowStart: Date;
  turnCount: number;
};

export async function loadChatHourQuotaForUser(
  userId: string,
  db: Db,
): Promise<UserChatHourQuotaRow | null> {
  const rows = await db
    .select({
      windowStart: userChatHourQuota.windowStart,
      turnCount: userChatHourQuota.turnCount,
    })
    .from(userChatHourQuota)
    .where(eq(userChatHourQuota.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function seedChatHourQuotaRow(
  userId: string,
  windowStartSql: ReturnType<typeof sql>,
  turnCount: number,
  db: Db,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO user_chat_hour_quota (user_id, window_start, turn_count)
    VALUES (${userId}, ${windowStartSql}, ${turnCount})
    ON CONFLICT (user_id) DO UPDATE SET
      window_start = EXCLUDED.window_start,
      turn_count = EXCLUDED.turn_count
  `);
}

export const PREVIOUS_UTC_HOUR_START_SQL = sql`(
  (date_trunc('hour', now() AT TIME ZONE 'UTC') - interval '1 hour') AT TIME ZONE 'UTC'
)`;

export const CURRENT_UTC_HOUR_START_SQL = UTC_HOUR_START_SQL;