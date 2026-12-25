// ============================================================================
// RIDER ROUTES
// ============================================================================

import { Router } from 'express';
import * as authController from '../controllers/auth.controller';
import * as riderController from '../controllers/rider.controller';
import {
  authenticate,
  requireRider,
  verifyRiderActive,
  authRateLimiter,
  otpRateLimiter,
  riderLocationRateLimiter,
  validate,
  riderSchemas,
  authSchemas,
  uploadDoorPicture as uploadDoorPictureMiddleware,
  uploadDeliveryProof,
} from '../middleware';

const router = Router();

// Rider login (public but rate limited)
// Same request rules as the customer sign-in: a missing / malformed phone used
// to throw inside the handler and answer 500 (G37).
router.post('/login', authRateLimiter, validate(authSchemas.riderLogin), authController.riderLogin);

// Forgotten password: a one-time code on WhatsApp / SMS, then a new password.
// Live only while real codes are being sent (never with OTP bypass on);
// /auth-options tells the app whether to show the link at all.
router.get('/auth-options', authController.riderAuthOptions);
router.post(
  '/forgot-password/start',
  otpRateLimiter,
  validate(authSchemas.riderForgotStart),
  authController.riderForgotPasswordStart
);
// No codes yet? The rider asks the office; the panel shows it on the rider.
router.post(
  '/forgot-password/request',
  otpRateLimiter,
  validate(authSchemas.riderForgotStart),
  authController.riderForgotPasswordRequest
);
router.post(
  '/forgot-password/reset',
  authRateLimiter,
  validate(authSchemas.riderForgotReset),
  authController.riderForgotPasswordReset
);

// All rider routes require authentication and rider role
router.use(authenticate);
router.use(requireRider);
router.use(verifyRiderActive);

// Profile
router.get('/profile', riderController.getRiderProfile);

// Tasks
router.get('/tasks/active', riderController.getActiveTasks);
router.get('/tasks/completed', riderController.getCompletedTasks);
router.get('/tasks', riderController.getTasks);
router.get('/tasks/:id', riderController.getTaskDetails);
router.put('/tasks/:id/accept', riderController.acceptTask);
router.post('/tasks/:id/accept', riderController.acceptTask);
router.put('/tasks/:id/pickup', riderController.confirmPickup);
router.patch(
  '/tasks/:id/status',
  validate(riderSchemas.updateTaskStatus),
  riderController.updateTaskStatus
);
router.post('/tasks/:id/cancel', riderController.cancelTaskByRider);
router.put('/tasks/:id/deliver', riderController.confirmDelivery);
router.post('/tasks/:id/deliver', riderController.confirmDelivery);
router.put('/tasks/:id/pin-location', validate(riderSchemas.updateLocation), riderController.pinLocation);
router.post('/tasks/:id/door-picture', uploadDoorPictureMiddleware, riderController.uploadDoorPicture);
// "I've arrived" — customer gets "Aapka order aapke darwaze par hai" (push + live + inbox).
router.post('/tasks/:id/arrived', riderController.markArrived);
// Proof-of-delivery photo (multipart field: delivery_proof; body stage=pickup|delivery).
router.post('/tasks/:id/proof', uploadDeliveryProof, riderController.uploadProofOfDelivery);

// An entry saved on the phone that the server refused — the office is told.
router.post('/sync-issues', validate(riderSchemas.syncIssue), riderController.reportSyncIssue);

// Call request (privacy protected)
router.post(
  '/call-request',
  validate(riderSchemas.callRequest),
  riderController.requestCall
);

// Location updates
router.put(
  '/location',
  riderLocationRateLimiter,
  validate(riderSchemas.updateLocation),
  riderController.updateLocation
);

// "Still here" from a phone with no usable position (indoors): no pin moves.
router.put('/location/alive', riderLocationRateLimiter, riderController.stillAlive);

// Status updates
router.put('/status', riderController.updateStatus);
router.put('/fcm-token', riderController.updateFcmToken);

// Earnings
router.get('/earnings/today', riderController.getTodayEarnings);

// Stats (today must come before generic /stats)
router.get('/stats/today', riderController.getTodayStats);

// Full stats (daily/weekly/monthly + payment)
router.get('/stats', riderController.getMyStats);

// Cash handed over to the company + customer reviews about this rider
router.get('/cash-settlements', riderController.getMyCashSettlements);
// "I handed in this much" — waits until the office has counted it.
router.get('/cash-hand-ins', riderController.getMyCash);
router.post('/cash-hand-ins', riderController.createCashHandIn);
router.post('/cash-hand-ins/:id/cancel', riderController.cancelCashHandIn);
router.get('/reviews', riderController.getMyReviews);

export default router;
