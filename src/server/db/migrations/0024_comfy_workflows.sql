CREATE TABLE `comfy_workflows` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`uid` text NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `comfy_workflows_uid_unique` ON `comfy_workflows` (`uid`);