-- ==============================================================================
-- Migration: 20261227120000_rd_device_session_postgrest_enforcement.sql
-- Purpose:
--   Close direct-to-Supabase PostgREST stale-session replay by validating the
--   active device-session state inside PostgreSQL Firebase identity/staff/admin
--   helpers (`rd_internal.current_verified_firebase_uid()`,
--   `rd_internal.is_rd_firebase_staff()`, `rd_internal.is_rd_firebase_admin()`)
--   while remaining strictly backward-compatible for callers before Firebase
--   custom-claim `session_ver` minting is active.
-- ==============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS rd_internal.staff_device_auth_watermarks (
  firebase_uid text PRIMARY KEY,
  min_auth_time_epoch bigint NOT NULL DEFAULT 0 CHECK (min_auth_time_epoch >= 0),
  require_session_ver boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

REVOKE ALL ON TABLE rd_internal.staff_device_auth_watermarks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE rd_internal.staff_device_auth_watermarks TO service_role;
ALTER TABLE rd_internal.staff_device_auth_watermarks ENABLE ROW LEVEL SECURITY;

-- Validates whether the authenticated caller's Firebase JWT is permitted against
-- persistent device-session state:
--   1. Rejects stale or expired `session_ver` claims immediately whenever a
--      `session_ver` claim is present.
--   2. Rejects pre-takeover / pre-signout JWTs whose `auth_time` predates
--      `staff_device_sessions.superseded_at` or `staff_device_auth_watermarks.min_auth_time_epoch`.
--   3. Enforces presence + match of `session_ver` whenever `require_session_ver = true`
--      on the caller's watermark (activated once custom-claim minting runs cleanly).
--   4. Leaves `rd_get_current_firebase_role()` intentionally exempt so a freshly
--      signed-in second device can resolve its allowlist role cleanly before
--      reaching `/api/auth/session/check` or `/api/auth/session/takeover`.
CREATE OR REPLACE FUNCTION rd_internal.is_caller_device_session_authorized(p_uid text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH sess AS (
    SELECT
      s.session_version,
      s.expires_at,
      s.superseded_at
    FROM rd_internal.staff_device_sessions s
    WHERE s.firebase_uid = p_uid
  ),
  wm AS (
    SELECT
      w.min_auth_time_epoch,
      w.require_session_ver
    FROM rd_internal.staff_device_auth_watermarks w
    WHERE w.firebase_uid = p_uid
  ),
  ctx AS (
    SELECT
      nullif(btrim(coalesce(auth.jwt() ->> 'session_ver', '')), '') AS claim_ver,
      nullif(btrim(coalesce(auth.jwt() ->> 'auth_time', '')), '') AS raw_auth_time
  )
  SELECT CASE
    WHEN p_uid IS NULL OR btrim(p_uid) = '' THEN false
    -- Any JWT carrying an explicit `auth_time` that predates explicit sign-out
    -- or device takeover is rejected immediately (even after session deletion).
    WHEN (SELECT raw_auth_time FROM ctx) IS NOT NULL AND (
      (SELECT raw_auth_time FROM ctx) !~ '^[0-9]+$'
      OR coalesce((SELECT wm.min_auth_time_epoch FROM wm), 0) > 0
        AND ((SELECT raw_auth_time FROM ctx))::bigint < (SELECT wm.min_auth_time_epoch FROM wm)
      OR (SELECT sess.superseded_at FROM sess) IS NOT NULL
        AND pg_catalog.to_timestamp(((SELECT raw_auth_time FROM ctx))::double precision)
          < (SELECT sess.superseded_at FROM sess)
    ) THEN false
    -- Any JWT carrying `session_ver` MUST match an active unexpired session row.
    WHEN (SELECT claim_ver FROM ctx) IS NOT NULL THEN (
      (SELECT claim_ver FROM ctx) ~ '^[0-9]+$'
      AND EXISTS (
        SELECT 1
        FROM sess
        WHERE sess.session_version = ((SELECT claim_ver FROM ctx))::bigint
          AND sess.expires_at > pg_catalog.now()
      )
    )
    -- If custom-claim `session_ver` enforcement is enabled for this UID,
    -- disallow tokens that omit `session_ver` (anti-downgrade guard).
    WHEN coalesce((SELECT wm.require_session_ver FROM wm), false) IS TRUE THEN false
    ELSE true
  END;
$$;

REVOKE ALL ON FUNCTION rd_internal.is_caller_device_session_authorized(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rd_internal.is_caller_device_session_authorized(text) TO service_role;

CREATE OR REPLACE FUNCTION rd_internal.current_verified_firebase_uid()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH base AS (
    SELECT CASE
      WHEN auth.role() = 'authenticated'
        AND auth.jwt() ->> 'iss' = 'https://securetoken.google.com/rd-time-management-web'
        AND auth.jwt() ->> 'aud' = 'rd-time-management-web'
        AND coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') <> 'anonymous'
        AND nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '') IS NOT NULL
      THEN btrim(auth.jwt() ->> 'sub')
      ELSE NULL
    END AS uid
  )
  SELECT CASE
    WHEN base.uid IS NULL THEN NULL
    WHEN rd_internal.is_caller_device_session_authorized(base.uid) THEN base.uid
    ELSE NULL
  END
  FROM base;
$$;

REVOKE ALL ON FUNCTION rd_internal.current_verified_firebase_uid() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rd_internal.current_verified_firebase_uid() TO service_role;

CREATE OR REPLACE FUNCTION rd_internal.is_rd_firebase_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN coalesce(auth.jwt() ->> 'role', '') = 'service_role' THEN true
    ELSE EXISTS (
      SELECT 1
      FROM rd_internal.firebase_staff_allowlist AS staff
      WHERE staff.firebase_uid = rd_internal.current_verified_firebase_uid()
        AND staff.active IS true
    )
  END;
$$;

REVOKE ALL ON FUNCTION rd_internal.is_rd_firebase_staff() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rd_internal.is_rd_firebase_staff() TO service_role;

CREATE OR REPLACE FUNCTION rd_internal.is_rd_firebase_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN coalesce(auth.jwt() ->> 'role', '') = 'service_role' THEN true
    ELSE EXISTS (
      SELECT 1
      FROM rd_internal.firebase_staff_allowlist AS account
      WHERE account.firebase_uid = rd_internal.current_verified_firebase_uid()
        AND account.active IS true
        AND account.account_role = 'admin'
    )
  END;
$$;

REVOKE ALL ON FUNCTION rd_internal.is_rd_firebase_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rd_internal.is_rd_firebase_admin() TO service_role;

CREATE OR REPLACE FUNCTION public.rd_backend_mark_session_ver_enforced(
  p_firebase_uid text,
  p_require boolean DEFAULT true,
  p_min_auth_time_epoch bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_now timestamptz := pg_catalog.now();
  v_floor bigint := coalesce(greatest(0, p_min_auth_time_epoch), 0);
BEGIN
  IF coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Backend service_role required.' USING ERRCODE = '42501';
  END IF;
  IF v_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM rd_internal.firebase_staff_allowlist a
    WHERE a.firebase_uid = v_uid AND a.active IS true
  ) THEN
    RAISE EXCEPTION 'Approved staff or admin account required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO rd_internal.staff_device_auth_watermarks (
    firebase_uid, min_auth_time_epoch, require_session_ver, updated_at
  )
  VALUES (v_uid, v_floor, coalesce(p_require, true), v_now)
  ON CONFLICT (firebase_uid) DO UPDATE
    SET min_auth_time_epoch = greatest(rd_internal.staff_device_auth_watermarks.min_auth_time_epoch, EXCLUDED.min_auth_time_epoch),
        require_session_ver = EXCLUDED.require_session_ver,
        updated_at = v_now;

  RETURN jsonb_build_object(
    'firebaseUid', v_uid,
    'requireSessionVer', coalesce(p_require, true),
    'minAuthTimeEpoch', v_floor
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rd_backend_mark_session_ver_enforced(text, boolean, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rd_backend_mark_session_ver_enforced(text, boolean, bigint) TO service_role;

-- Record sign-out epoch watermarks cleanly whenever an active device releases its session
CREATE OR REPLACE FUNCTION public.rd_release_staff_session(
  p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid text := rd_internal.current_verified_firebase_uid();
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_now timestamptz := pg_catalog.now();
  v_deleted integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT public.is_rd_firebase_staff() THEN
    RAISE EXCEPTION 'Approved staff or admin account required.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  IF length(v_sess) < 16 OR length(v_sess) > 128 THEN
    RETURN jsonb_build_object('released', false);
  END IF;

  DELETE FROM rd_internal.staff_device_sessions
  WHERE firebase_uid = v_uid
    AND active_session_id = v_sess;
  GET DIAGNOSTICS v_deleted = row_count;

  IF v_deleted > 0 THEN
    INSERT INTO rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id
    )
    VALUES (v_uid, 'SIGNOUT', v_sess);

    INSERT INTO rd_internal.staff_device_auth_watermarks (
      firebase_uid, min_auth_time_epoch, updated_at
    )
    VALUES (v_uid, pg_catalog.floor(pg_catalog.date_part('epoch', v_now))::bigint, v_now)
    ON CONFLICT (firebase_uid) DO UPDATE
      SET min_auth_time_epoch = greatest(
            rd_internal.staff_device_auth_watermarks.min_auth_time_epoch,
            EXCLUDED.min_auth_time_epoch
          ),
          updated_at = v_now;
  END IF;

  RETURN jsonb_build_object('released', v_deleted > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.rd_release_staff_session(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rd_release_staff_session(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rd_backend_release_staff_session(
  p_firebase_uid text,
  p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid text := nullif(btrim(coalesce(p_firebase_uid, '')), '');
  v_sess text := btrim(coalesce(p_session_id, ''));
  v_now timestamptz := pg_catalog.now();
  v_deleted integer := 0;
BEGIN
  IF coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(current_setting('request.jwt.claim.role', true), ''), '') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Backend service_role required.' USING ERRCODE = '42501';
  END IF;
  IF v_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM rd_internal.firebase_staff_allowlist a
    WHERE a.firebase_uid = v_uid AND a.active IS true
  ) THEN
    RAISE EXCEPTION 'Approved staff or admin account required.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rd_staff_device_session:' || v_uid));

  IF length(v_sess) < 16 OR length(v_sess) > 128 THEN
    RETURN jsonb_build_object('released', false);
  END IF;

  DELETE FROM rd_internal.staff_device_sessions
  WHERE firebase_uid = v_uid
    AND active_session_id = v_sess;
  GET DIAGNOSTICS v_deleted = row_count;

  IF v_deleted > 0 THEN
    INSERT INTO rd_internal.staff_device_session_audit (
      firebase_uid, event_type, previous_session_id
    )
    VALUES (v_uid, 'SIGNOUT', v_sess);

    INSERT INTO rd_internal.staff_device_auth_watermarks (
      firebase_uid, min_auth_time_epoch, updated_at
    )
    VALUES (v_uid, pg_catalog.floor(pg_catalog.date_part('epoch', v_now))::bigint, v_now)
    ON CONFLICT (firebase_uid) DO UPDATE
      SET min_auth_time_epoch = greatest(
            rd_internal.staff_device_auth_watermarks.min_auth_time_epoch,
            EXCLUDED.min_auth_time_epoch
          ),
          updated_at = v_now;
  END IF;

  RETURN jsonb_build_object('released', v_deleted > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.rd_backend_release_staff_session(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rd_backend_release_staff_session(text, text) TO service_role;

COMMIT;
