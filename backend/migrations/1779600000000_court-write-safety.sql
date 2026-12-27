-- Up Migration
-- Track who created a court, hide soft-deleted courts from reads, cap facility
-- names, and store deletion requests so the same user cannot email the admin twice.

ALTER TABLE courts
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id),
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE;

CREATE INDEX IF NOT EXISTS idx_courts_created_by ON courts (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_courts_deleted_at ON courts (deleted_at) WHERE deleted_at IS NOT NULL;

ALTER TABLE courts
    DROP CONSTRAINT IF EXISTS chk_facility_name_length;
ALTER TABLE courts
    ADD CONSTRAINT chk_facility_name_length
    CHECK (facility_name IS NULL OR char_length(facility_name) <= 200);

CREATE TABLE IF NOT EXISTS court_deletion_requests (
    id SERIAL PRIMARY KEY,
    court_id INTEGER NOT NULL REFERENCES courts(id),
    user_id UUID NOT NULL REFERENCES users(id),
    reason TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    emailed_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (court_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_court_deletion_requests_court_emailed
    ON court_deletion_requests (court_id, emailed_at DESC)
    WHERE emailed_at IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS idx_court_deletion_requests_court_emailed;
DROP TABLE IF EXISTS court_deletion_requests;
ALTER TABLE courts DROP CONSTRAINT IF EXISTS chk_facility_name_length;
DROP INDEX IF EXISTS idx_courts_deleted_at;
DROP INDEX IF EXISTS idx_courts_created_by;
ALTER TABLE courts DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE courts DROP COLUMN IF EXISTS created_by;
