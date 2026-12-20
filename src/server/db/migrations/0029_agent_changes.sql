CREATE TABLE `agent_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer NOT NULL,
	`item_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`target_label` text DEFAULT '' NOT NULL,
	`op` text NOT NULL,
	`before` text,
	`after` text,
	`undoable` integer DEFAULT 1 NOT NULL,
	`undone_at` text,
	`created_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `agent_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_changes_session_idx` ON `agent_changes` (`session_id`,`seq`);--> statement-breakpoint
CREATE INDEX `agent_changes_item_idx` ON `agent_changes` (`item_id`);--> statement-breakpoint
CREATE INDEX `agent_changes_target_idx` ON `agent_changes` (`target_type`,`target_id`);--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `mode` text;