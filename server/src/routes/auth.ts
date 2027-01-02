import { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  assertLoginAttemptAllowed,
  clearLoginAttempts,
  createDashboardAccessToken,
  getDashboardAuthenticationProvider,
  getDashboardAccessToken,
  hasDashboardAccess,
  isFirebaseAuthenticationEnabled,
  isDashboardAccessRequired,
  validateDashboardAccessPassword,
  verifyAuthorizedFirebaseUserDetailed,
  verifyServerReleaseInvalidationSecret,
} from '../middleware/dashboardAccess.js';
import {
  DEPLOYMENT_INVALIDATED_MESSAGE,
  DeviceSessionBackendError,
  deviceSessionRegistry,
  SESSION_SUPERSEDED_MESSAGE,
  SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
} from '../services/deviceSessionService.js';

export const authRouter = Router();

authRouter.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);

function sendDeviceSessionError(response: Response, err: unknown): void {
  if (err instanceof DeviceSessionBackendError) {
    response.status(err.status).json({
      error: err.message,
      code: err.code,
    });
    return;
  }
  response.status(503).json({
    error: err instanceof Error ? err.message : 'Device session service is temporarily unavailable.',
    code: 'DEVICE_SESSION_DB_UNAVAILABLE',
  });
}

authRouter.get('/status', async (request: Request, response: Response) => {
  const required = isDashboardAccessRequired();
  response.json({
    required,
    authenticated: await hasDashboardAccess(getDashboardAccessToken(request)),
    provider: getDashboardAuthenticationProvider(),
  });
});

async function requireVerifiedFirebaseUid(
  request: Request,
  response: Response,
): Promise<{ readonly uid: string; readonly authTime: number | null } | null> {
  if (!isFirebaseAuthenticationEnabled()) {
    response.status(503).json({
      error: 'Single-active-device session enforcement requires Firebase authentication to be enabled on the server.',
      code: 'FIREBASE_AUTH_NOT_ENABLED',
    });
    return null;
  }

  const authResult = await verifyAuthorizedFirebaseUserDetailed(getDashboardAccessToken(request));
  if (!authResult.ok || !authResult.identity.role) {
    const status = !authResult.ok ? authResult.status : 403;
    const code = !authResult.ok ? authResult.code : 'ROLE_UNAUTHORIZED';
    const error = !authResult.ok ? authResult.error : 'Approved Firebase staff or admin account is required.';
    response.status(status).json({ error, code });
    return null;
  }
  return { uid: authResult.identity.uid, authTime: authResult.authTime };
}

authRouter.post('/session/check', async (request: Request, response: Response) => {
  const verified = await requireVerifiedFirebaseUid(request, response);
  if (!verified) return;

  try {
    const result = await deviceSessionRegistry.checkOrClaim(
      verified.uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      request.body?.deviceLabel,
      verified.authTime,
    );
    if (result.status === 'DEPLOYMENT_INVALIDATED') {
      response.status(401).json({
        ...result,
        code: 'DEPLOYMENT_INVALIDATED',
        error: result.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      });
      return;
    }
    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/session/takeover', async (request: Request, response: Response) => {
  const verified = await requireVerifiedFirebaseUid(request, response);
  if (!verified) return;

  try {
    const result = await deviceSessionRegistry.takeover(
      verified.uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      request.body?.deviceLabel,
      typeof request.body?.idempotencyKey === 'string' ? request.body.idempotencyKey : null,
      verified.authTime,
    );

    if (result.status === 'DEPLOYMENT_INVALIDATED') {
      response.status(401).json({
        ...result,
        code: 'DEPLOYMENT_INVALIDATED',
        error: result.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      });
      return;
    }

    if (result.status === 'REVOCATION_UNAVAILABLE') {
      response.status(503).json({
        ...result,
        code: 'TAKEOVER_UNAVAILABLE',
        error: result.message || SESSION_TAKEOVER_UNAVAILABLE_MESSAGE,
      });
      return;
    }

    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/session/heartbeat', async (request: Request, response: Response) => {
  const verified = await requireVerifiedFirebaseUid(request, response);
  if (!verified) return;

  const sessionVersion =
    typeof request.body?.sessionVersion === 'number' && Number.isInteger(request.body.sessionVersion)
      ? request.body.sessionVersion
      : null;

  try {
    const result = await deviceSessionRegistry.verifyHeartbeat(
      verified.uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      sessionVersion,
      verified.authTime,
    );

    if (result.status === 'DEPLOYMENT_INVALIDATED') {
      response.status(401).json({
        ...result,
        code: 'DEPLOYMENT_INVALIDATED',
        error: result.message || DEPLOYMENT_INVALIDATED_MESSAGE,
      });
      return;
    }

    if (result.status === 'REVOKED') {
      response.status(409).json({
        ...result,
        code: 'SESSION_SUPERSEDED',
        error: result.message || SESSION_SUPERSEDED_MESSAGE,
      });
      return;
    }

    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/session/signout', async (request: Request, response: Response) => {
  const verified = await requireVerifiedFirebaseUid(request, response);
  if (!verified) return;

  try {
    const result = await deviceSessionRegistry.signOut(
      verified.uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
    );
    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/release-invalidate', async (request: Request, response: Response) => {
  const configured = String(process.env.DEPLOYMENT_INVALIDATION_SECRET || '').trim();
  if (!configured) {
    response.status(503).json({
      code: 'INVALIDATION_SECRET_UNCONFIGURED',
      error: 'DEPLOYMENT_INVALIDATION_SECRET is not configured.',
    });
    return;
  }

  const headerSecret =
    String(request.headers['x-rd-release-secret'] || '').trim()
    || (String(request.headers.authorization || '').startsWith('Bearer ')
      ? String(request.headers.authorization).slice(7).trim()
      : '');
  if (!verifyServerReleaseInvalidationSecret(headerSecret)) {
    response.status(401).json({
      code: 'UNAUTHORIZED_RELEASE_HOOK',
      error: 'Unauthorized release invalidation request.',
    });
    return;
  }

  const environment = String(request.body?.environment || '').trim().toLowerCase();
  if (environment !== 'production') {
    response.status(400).json({
      code: 'NON_PRODUCTION_IGNORED',
      error: 'Global session invalidation only runs for verified production deployments.',
    });
    return;
  }

  const releaseId = String(request.body?.releaseId || '').trim();
  if (!releaseId || releaseId.length > 160) {
    response.status(400).json({
      code: 'VALIDATION_ERROR',
      error: 'A valid releaseId (1..160 chars) is required.',
    });
    return;
  }

  try {
    const result = await deviceSessionRegistry.advanceDeploymentCutoff({
      releaseId,
      commitSha: typeof request.body?.commitSha === 'string' ? request.body.commitSha.trim() : null,
      deploymentUrl: typeof request.body?.deploymentUrl === 'string' ? request.body.deploymentUrl.trim() : null,
      environment,
      actor: typeof request.body?.actor === 'string' ? request.body.actor.trim() : 'server-release-cutover',
      minAuthTimeEpoch:
        typeof request.body?.minAuthTimeEpoch === 'number' && Number.isFinite(request.body.minAuthTimeEpoch)
          ? Math.floor(request.body.minAuthTimeEpoch)
          : null,
    });
    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/login', (request: Request, response: Response) => {
  if (isFirebaseAuthenticationEnabled()) {
    response.status(410).json({
      error: 'Dashboard sign-in is handled by Firebase Email/Password authentication.',
      code: 'FIREBASE_AUTH_REQUIRED',
    });
    return;
  }

  if (!isDashboardAccessRequired()) {
    response.json({ required: false, token: null });
    return;
  }

  if (!assertLoginAttemptAllowed(request)) {
    response.status(429).json({ error: 'Too many sign-in attempts. Try again in a few minutes.' });
    return;
  }

  if (!validateDashboardAccessPassword(request.body?.password)) {
    response.status(401).json({ error: 'Incorrect access password.' });
    return;
  }

  clearLoginAttempts(request);
  response.json({
    required: true,
    token: createDashboardAccessToken(),
  });
});
