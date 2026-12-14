-- Custom SQL migration file, put your code below! --
INSERT INTO `generation_steps`(`generation_id`, `step`, `started_at`, `finished_at`, `finish_reason`,
	`input_tokens`, `output_tokens`, `total_tokens`, `reasoning_tokens`, `cached_input_tokens`,
	`cache_write_input_tokens`, `provider_usage`)
SELECT g.`id`, s.`key`, s.`value` ->> '$.startedAt', s.`value` ->> '$.finishedAt', s.`value` ->> '$.finishReason',
	s.`value` ->> '$.usage.inputTokens', s.`value` ->> '$.usage.outputTokens', s.`value` ->> '$.usage.totalTokens',
	s.`value` ->> '$.usage.reasoningTokens', s.`value` ->> '$.usage.cachedInputTokens',
	s.`value` ->> '$.usage.cacheWriteInputTokens', nullif(s.`value` -> '$.usage.raw', 'null')
FROM `generations` g, json_each(g.`steps`) s;
--> statement-breakpoint
INSERT INTO `generation_attempts`(`generation_id`, `step`, `attempt`, `started_at`, `finished_at`, `status`, `error`)
SELECT g.`id`, s.`key`, a.`key`, a.`value` ->> '$.startedAt', a.`value` ->> '$.finishedAt',
	a.`value` ->> '$.status', a.`value` ->> '$.error'
FROM `generations` g, json_each(g.`steps`) s, json_each(s.`value`, '$.attempts') a;
--> statement-breakpoint
INSERT INTO `generation_tool_runs`(`generation_id`, `step`, `position`, `tool_call_id`, `tool_name`,
	`started_at`, `finished_at`, `is_error`)
SELECT g.`id`, s.`key`, r.`key`, r.`value` ->> '$.toolCallId', r.`value` ->> '$.toolName',
	r.`value` ->> '$.startedAt', r.`value` ->> '$.finishedAt', r.`value` ->> '$.isError'
FROM `generations` g, json_each(g.`steps`) s, json_each(s.`value`, '$.toolRuns') r;
--> statement-breakpoint
-- Generations recorded before steps were stored made a single LLM call, or
-- none when they have no attempts.
INSERT INTO `generation_steps`(`generation_id`, `step`, `started_at`, `finished_at`, `finish_reason`,
	`input_tokens`, `output_tokens`, `total_tokens`, `reasoning_tokens`, `cached_input_tokens`,
	`cache_write_input_tokens`, `provider_usage`)
SELECT `id`, 0, `started_at`, `finished_at`, `finish_reason`,
	`usage` ->> '$.inputTokens', `usage` ->> '$.outputTokens', `usage` ->> '$.totalTokens',
	`usage` ->> '$.reasoningTokens', `usage` ->> '$.cachedInputTokens',
	`usage` ->> '$.cacheWriteInputTokens', nullif(`usage` -> '$.raw', 'null')
FROM `generations`
WHERE `steps` IS NULL AND json_array_length(`attempts`) > 0;
--> statement-breakpoint
INSERT INTO `generation_attempts`(`generation_id`, `step`, `attempt`, `started_at`, `finished_at`, `status`, `error`)
SELECT g.`id`, 0, a.`key`, a.`value` ->> '$.startedAt', a.`value` ->> '$.finishedAt',
	a.`value` ->> '$.status', a.`value` ->> '$.error'
FROM `generations` g, json_each(g.`attempts`) a
WHERE g.`steps` IS NULL;
--> statement-breakpoint
-- The output of a reply equals its message, except where the generation was cut
-- off and so recorded none. The output of old title generations is unknown.
UPDATE `generations` SET `output` = (
	SELECT m.`content` FROM `messages` m WHERE m.`generation_id` = `generations`.`id`
)
WHERE `output` IS NULL
	AND `purpose` = 'reply'
	AND `status` <> 'running'
	AND coalesce(`error` ->> '$.code', '') NOT IN ('interrupted', 'save_failed');
