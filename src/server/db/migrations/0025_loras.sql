CREATE TABLE `image_loras` (
	`image_id` integer NOT NULL,
	`lora_name` text NOT NULL,
	`strength` real NOT NULL,
	PRIMARY KEY(`image_id`, `lora_name`),
	FOREIGN KEY (`image_id`) REFERENCES `generated_images`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `image_loras_lora_name_idx` ON `image_loras` (`lora_name`);--> statement-breakpoint
CREATE TABLE `loras` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`triggers` text DEFAULT '[]' NOT NULL,
	`default_strength` real DEFAULT 1 NOT NULL,
	`memo` text,
	`thumbnail_image_id` integer,
	`meta_read_at` text,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `loras_name_unique` ON `loras` (`name`);--> statement-breakpoint
ALTER TABLE `characters` ADD `loras` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `library_characters` ADD `loras` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `project_scenes` ADD `loras` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `project_scenes` ADD `lora_off` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `prompt_bundles` ADD `loras` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `scenes` ADD `loras` text DEFAULT '[]' NOT NULL;