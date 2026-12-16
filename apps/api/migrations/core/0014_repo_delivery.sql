ALTER TABLE `linked_repo` ADD `delivery` text DEFAULT 'off' NOT NULL;--> statement-breakpoint
UPDATE `linked_repo` SET `delivery` = (SELECT `delivery` FROM `project` WHERE `project`.`id` = `linked_repo`.`project_id`);
