import {
  authenticateStaffRequestEdge,
  callServiceRoleRpc,
  createOrLookupFirebaseStaffUserEdge,
  jsonResponse,
  type PagesHandler,
  readJsonObjectBody,
} from '../../_lib/edgeSession';

const ALLOWED_MODES = new Set([
  'fixedTimer',
  'openTimer',
  'advancedBooking',
  'nextAvailable',
  'posBills',
]);

const ALLOWED_PAGES = new Set([
  'operationsBoard',
  'livePage',
  'printSettings',
]);

function normalizeStringArrayStrict(
  raw: unknown,
  allowlist: ReadonlySet<string>,
  fallback: readonly string[],
  fieldName: string,
): { readonly ok: true; readonly values: string[] } | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, values: [...fallback] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `${fieldName} must be an array of allowlisted permission keys.` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: `${fieldName} contains non-string entries.` };
    }
    const trimmed = item.trim();
    if (!allowlist.has(trimmed)) {
      return {
        ok: false,
        error: `Permission '${trimmed}' in ${fieldName} is not allowlisted for Staff accounts.`,
      };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return { ok: true, values: out };
}

export const onRequestPost: PagesHandler = async (context) => {
  const auth = await authenticateStaffRequestEdge(context.request, context.env);
  if (!auth.ok) return auth.response;

  if (auth.role !== 'admin') {
    return jsonResponse(
      {
        code: 'ROLE_FORBIDDEN',
        error: 'Only administrators can create or update staff access accounts.',
      },
      403,
    );
  }

  const parsedBody = await readJsonObjectBody(context.request);
  if (!parsedBody.ok) return parsedBody.response;

  const body = parsedBody.body;
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const displayName = typeof body.displayName === 'string' && body.displayName.trim()
    ? body.displayName.trim().slice(0, 120)
    : null;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse(
      { code: 'VALIDATION_ERROR', error: 'A valid staff email address is required.' },
      400,
    );
  }

  if (password.length < 8 || password.length > 128) {
    return jsonResponse(
      { code: 'VALIDATION_ERROR', error: 'Password must be between 8 and 128 characters.' },
      400,
    );
  }

  const modesRes = normalizeStringArrayStrict(
    body.allowedModes,
    ALLOWED_MODES,
    ['fixedTimer'],
    'allowedModes',
  );
  if (!modesRes.ok) {
    return jsonResponse({ code: 'VALIDATION_ERROR', error: modesRes.error }, 400);
  }

  const pagesRes = normalizeStringArrayStrict(
    body.allowedPages,
    ALLOWED_PAGES,
    ['livePage'],
    'allowedPages',
  );
  if (!pagesRes.ok) {
    return jsonResponse({ code: 'VALIDATION_ERROR', error: pagesRes.error }, 400);
  }

  const firebaseRes = await createOrLookupFirebaseStaffUserEdge(
    { email, password, displayName },
    context.env,
  );
  if (!firebaseRes.ok) {
    return jsonResponse({ code: firebaseRes.code, error: firebaseRes.error }, firebaseRes.status);
  }

  // Always registers as 'staff' inside PostgreSQL regardless of client fields.
  const registerRes = await callServiceRoleRpc<Record<string, unknown>>(
    'rd_backend_register_staff_account',
    {
      p_firebase_uid: firebaseRes.uid,
      p_email: firebaseRes.email,
      p_display_name: firebaseRes.displayName,
      p_allowed_modes: modesRes.values,
      p_allowed_pages: pagesRes.values,
      p_actor_uid: auth.uid,
    },
    context.env,
  );

  if (!registerRes.ok) {
    return jsonResponse({ code: registerRes.code, error: registerRes.error }, registerRes.status);
  }

  return jsonResponse(
    {
      ok: true,
      account: registerRes.data,
      createdNewFirebaseUser: firebaseRes.createdNew,
    },
    201,
  );
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
