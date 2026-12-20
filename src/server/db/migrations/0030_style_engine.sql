ALTER TABLE `styles` ADD `engine` text DEFAULT 'nai' NOT NULL;--> statement-breakpoint
UPDATE `styles` SET `engine` = 'comfyui' WHERE (json_valid(`loras`) AND json_array_length(`loras`) > 0) OR (`params` IS NOT NULL AND json_valid(`params`) AND (COALESCE(json_extract(`params`, '$.comfySampler'), '') <> '' OR COALESCE(json_extract(`params`, '$.comfyScheduler'), '') <> ''));--> statement-breakpoint
UPDATE `styles` SET `params` = json_remove(`params`, '$.sampler', '$.scheduler') WHERE `engine` = 'comfyui' AND `params` IS NOT NULL AND json_valid(`params`);--> statement-breakpoint
UPDATE `styles` SET `params` = json_remove(`params`, '$.comfySampler', '$.comfyScheduler') WHERE `engine` = 'nai' AND `params` IS NOT NULL AND json_valid(`params`);
