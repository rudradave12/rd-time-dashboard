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
} from '../middleware/dashboardAccess.js';
import {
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

async function requireVerifiedFirebaseUid(request: Request, response: Response): Promise<string | null> {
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
  return authResult.identity.uid;
}

authRouter.post('/session/check', async (request: Request, response: Response) => {
  const uid = await requireVerifiedFirebaseUid(request, response);
  if (!uid) return;

  try {
    const result = await deviceSessionRegistry.checkOrClaim(
      uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      request.body?.deviceLabel,
    );
    response.json(result);
  } catch (err) {
    sendDeviceSessionError(response, err);
  }
});

authRouter.post('/session/takeover', async (request: Request, response: Response) => {
  const uid = await requireVerifiedFirebaseUid(request, response);
  if (!uid) return;

  try {
    const result = await deviceSessionRegistry.takeover(
      uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      request.body?.deviceLabel,
      typeof request.body?.idempotencyKey === 'string' ? request.body.idempotencyKey : null,
    );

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
  const uid = await requireVerifiedFirebaseUid(request, response);
  if (!uid) return;

  const sessionVersion =
    typeof request.body?.sessionVersion === 'number' && Number.isInteger(request.body.sessionVersion)
      ? request.body.sessionVersion
      : null;

  try {
    const result = await deviceSessionRegistry.verifyHeartbeat(
      uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
      sessionVersion,
    );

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
  const uid = await requireVerifiedFirebaseUid(request, response);
  if (!uid) return;

  try {
    const result = await deviceSessionRegistry.signOut(
      uid,
      typeof request.body?.sessionId === 'string' ? request.body.sessionId : null,
    );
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
