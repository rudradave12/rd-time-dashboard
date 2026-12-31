import {
  authenticateStaffRequestEdge,
  callServiceRoleRpc,
  jsonResponse,
  type PagesHandler,
  readJsonObjectBody,
  sanitizeSessionId,
} from '../../../_lib/edgeSession';

export const onRequestPost: PagesHandler = async (context) => {
  const auth = await authenticateStaffRequestEdge(context.request, context.env);
  if (!auth.ok) return auth.response;

  const parsedBody = await readJsonObjectBody(context.request);
  if (!parsedBody.ok) return parsedBody.response;

  const sessionId = sanitizeSessionId(parsedBody.body.sessionId);
  if (!sessionId) {
    return jsonResponse({ released: false }, 200);
  }

  const rpcRes = await callServiceRoleRpc<{ released: boolean }>(
    'rd_backend_release_staff_session',
    {
      p_firebase_uid: auth.uid,
      p_session_id: sessionId,
    },
    context.env,
  );

  if (!rpcRes.ok) {
    return jsonResponse({ code: rpcRes.code, error: rpcRes.error }, rpcRes.status);
  }

  return jsonResponse(rpcRes.data, 200);
};

export const onRequest: PagesHandler = async () =>
  jsonResponse({ code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }, 405);
