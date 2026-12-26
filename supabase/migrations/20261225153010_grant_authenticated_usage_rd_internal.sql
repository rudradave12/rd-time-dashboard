-- Allow authenticated callers to execute the existing public Firebase role wrappers.
-- This grants schema USAGE only. It does not grant table access or CREATE.
GRANT USAGE ON SCHEMA rd_internal TO authenticated;
