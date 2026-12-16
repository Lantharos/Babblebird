CREATE TABLE `linked_repo` (
	`project_id` text NOT NULL,
	`repo` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`repo_id` integer,
	`installation_id` integer,
	`default_branch` text,
	`head_sha` text,
	`areas` text DEFAULT '[]' NOT NULL,
	`problem` text,
	PRIMARY KEY(`project_id`, `repo`),
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `linked_repo_id` ON `linked_repo` (`repo_id`);--> statement-breakpoint
CREATE TABLE `__new_delivery` (
	`project_id` text NOT NULL,
	`repo` text DEFAULT '' NOT NULL,
	`branch_sha` text,
	`base_sha` text,
	`closed_at` integer,
	`pull_number` integer,
	`sent_at` integer,
	`merged_at` integer,
	`problem` text,
	`sent_paths` text DEFAULT '[]' NOT NULL,
	`checks` text,
	PRIMARY KEY(`project_id`, `repo`),
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_delivery`("project_id", "repo", "branch_sha", "base_sha", "closed_at", "pull_number", "sent_at", "merged_at", "problem", "sent_paths", "checks") SELECT "project_id", '', "branch_sha", "base_sha", "closed_at", "pull_number", "sent_at", "merged_at", "problem", "sent_paths", "checks" FROM `delivery`;--> statement-breakpoint
DROP TABLE `delivery`;--> statement-breakpoint
ALTER TABLE `__new_delivery` RENAME TO `delivery`;