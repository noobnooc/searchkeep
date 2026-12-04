CREATE TABLE `search_branded` (
	`site_id` text NOT NULL,
	`source` text NOT NULL,
	`date` text NOT NULL,
	`branded` text NOT NULL,
	`clicks` integer NOT NULL,
	`impressions` integer NOT NULL,
	`position_sum` real,
	PRIMARY KEY(`site_id`, `source`, `date`, `branded`)
);
