import { Request, Response, Router } from 'express';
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
} from '../middleware/dashboardAccess.js';

export const authRouter = Router();

authRouter.get('/status', async (request: Request, response: Response) => {
  const required = isDashboardAccessRequired();
  response.json({
    required,
    authenticated: await hasDashboardAccess(getDashboardAccessToken(request)),
    provider: getDashboardAuthenticationProvider(),
  });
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
