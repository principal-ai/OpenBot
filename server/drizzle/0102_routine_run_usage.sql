ALTER TABLE "routine_runs" ADD COLUMN "usage" jsonb;
-- Runs that closed before this column existed: sum the calls inside each run's window.
UPDATE "routine_runs" r SET "usage" = u.usage
FROM (
  SELECT r2.id, jsonb_build_object(
    'calls', count(*),
    'inputTokens', coalesce(sum(m.input_tokens), 0),
    'cachedTokens', coalesce(sum(m.cache_read_tokens), 0),
    'outputTokens', coalesce(sum(m.output_tokens), 0),
    'reasoningTokens', coalesce(sum(m.reasoning_tokens), 0)
  ) AS usage
  FROM "routine_runs" r2
  JOIN "model_calls" m ON m.initiator_id = r2.routine_id
    AND m.created_at >= r2.started_at AND m.created_at <= r2.finished_at
  WHERE r2.finished_at IS NOT NULL
  GROUP BY r2.id
) u
WHERE r.id = u.id;
