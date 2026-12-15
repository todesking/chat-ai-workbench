-- Custom SQL migration file, put your code below! --
-- The raw data is about to reference its step: give the steps that have raw
-- data but no row one, timed like their generation.
INSERT INTO `generation_steps`(`generation_id`, `step`, `started_at`, `finished_at`)
SELECT r.`generation_id`, r.`step`, g.`started_at`, g.`finished_at`
FROM (
	SELECT `generation_id`, `step` FROM `generation_raw`
	UNION
	SELECT `generation_id`, `step` FROM `generation_raw_chunks`
) r
JOIN `generations` g ON g.`id` = r.`generation_id`
WHERE NOT EXISTS (
	SELECT 1 FROM `generation_steps` s
	WHERE s.`generation_id` = r.`generation_id` AND s.`step` = r.`step`
);
