ALTER TABLE `generated_images` ADD `has_alpha` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `generated_images` ADD `cutout_path` text;--> statement-breakpoint
ALTER TABLE `generated_images` ADD `cutout_thumbnail_path` text;