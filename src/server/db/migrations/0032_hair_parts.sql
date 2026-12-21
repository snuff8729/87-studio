ALTER TABLE `character_scene_overrides` ADD `hair` text;--> statement-breakpoint
ALTER TABLE `library_characters` ADD `default_hair` text;--> statement-breakpoint
ALTER TABLE `outfit_items` ADD `kind` text DEFAULT 'outfit' NOT NULL;--> statement-breakpoint
INSERT INTO `library_areas` (`name`, `sort_order`) SELECT 'Hair', 8 WHERE NOT EXISTS (SELECT 1 FROM `library_areas` WHERE `name` = 'Hair');
