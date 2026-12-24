-- How many sample events the playground has sent on each UTC day.
CREATE TABLE playground_days (
  day TEXT PRIMARY KEY,
  sent INTEGER NOT NULL
);
