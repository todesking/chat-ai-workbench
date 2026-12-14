-- Custom SQL migration file, put your code below! --
INSERT INTO `generation_raw_chunks`(`generation_id`, `step`, `seq`, `chunks`)
SELECT `generation_id`, `step`, 0, `response_chunks` FROM `generation_raw`
WHERE json_array_length(`response_chunks`) > 0;
