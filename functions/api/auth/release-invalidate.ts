import {
  advanceDeploymentCutoffEdge,
  constantTimeEqualEdge,
  jsonResponse,
  type PagesHandler,
  readJsonObjectBody,
} from '../../_lib/edgeSession';

export const onRequestPost: PagesHandler = async (context) => {
  const configuredSecret = String(context.env.DEPLOYMENT_INVALIDATION_SECRET || '').trim();
  if (!configuredSecret) {
    return jsonResponse(
      {
        code: 'INVALIDATION_SECRET_UNCONFIGURED',
        error: 'DEPLOYMENT_INVALIDATION_SECRET is not configured on Cloudflare Pages.',
      },
      503,
    );
  }

  const headerSecret =
    context.request.headers.get('X-RD-Release-Secret')?.trim()
    || (() => {
      const auth = context.request.headers.get('Authorization') || '';
      return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    })();

  if (!(await constantTimeEqualEdge(headerSecret, configuredSecret))) {
    return jsonResponse(
      {
        code: 'UNAUTHORIZED_RELEASE_HOOK',
        error: 'Unauthorized release invalidation request.',
      },
      401,
    );
  }

  const parsedBody = await readJsonObjectBody(context.request);
  if (!parsedBody.ok) return parsedBody.response;

  const environment = String(parsedBody.body.environment || '').trim().toLowerCase();
  if (environment !== 'production') {
    return jsonResponse(
      {
        code: 'NON_PRODUCTION_IGNORED',
        error: 'Global session invalidation only runs for verified production deployments.',
      },
      400,
    );
  }

  const releaseId = String(parsedBody.body.releaseId || '').trim();
  if (!releaseId || releaseId.length > 160) {
    return jsonResponse(
      {
        code: 'VALIDATION_ERROR',
        error: 'A valid releaseId (1..160 chars) is required.',
      },
      400,
    );
  }

  const commitSha = typeof parsedBody.body.commitSha === 'string' && parsedBody.body.commitSha.trim()
    ? parsedBody.body.commitSha.trim().slice(0, 64)
    : null;
  const deploymentUrl = typeof parsedBody.body.deploymentUrl === 'string' && parsedBody.body.deploymentUrl.trim()
    ? parsedBody.body.deploymentUrl.trim().slice(0, 300)
    : null;
  const actor = typeof parsedBody.body.actor === 'string' && parsedBody.body.actor.trim()
    ? parsedBody.body.actor.trim().slice(0, 120)
    : 'cloudflare-release-cutover';
  const rawMinEpoch = parsedBody.body.minAuthTimeEpoch;
  const minAuthTimeEpoch =
    typeof rawMinEpoch === 'number' && Number.isFinite(rawMinEpoch) && rawMinEpoch > 0
      ? Math.floor(rawMinEpoch)
      : null;

  const rpcRes = await advanceDeploymentCutoffEdge(
    {
      releaseId,
      commitSha,
      deploymentUrl,
      environment,
      actor,
      minAuthTimeEpoch,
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
