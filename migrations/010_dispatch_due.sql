-- When a waiting order's next check is overdue. Only used where no sweeper runs.
ALTER TABLE orders ADD COLUMN dispatch_due_at timestamptz;
