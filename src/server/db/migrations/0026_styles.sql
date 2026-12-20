CREATE TABLE `image_styles` (
	`image_id` integer NOT NULL,
	`style_id` integer NOT NULL,
	PRIMARY KEY(`image_id`, `style_id`),
	FOREIGN KEY (`image_id`) REFERENCES `generated_images`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`style_id`) REFERENCES `styles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `image_styles_style_id_idx` ON `image_styles` (`style_id`);--> statement-breakpoint
CREATE TABLE `styles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`prompt` text DEFAULT '' NOT NULL,
	`negative` text DEFAULT '' NOT NULL,
	`params` text,
	`loras` text DEFAULT '[]' NOT NULL,
	`thumbnail_image_id` integer,
	`preview_path` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `styles_name_unique` ON `styles` (`name`);--> statement-breakpoint
ALTER TABLE `project_scenes` ADD `style` text;