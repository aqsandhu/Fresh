// ============================================================================
// RESTAURANT ROUTES (public + restaurant-authed). Mounted at /api/restaurant.
// Admin management lives under /api/admin/restaurants.
// ============================================================================

import { Router } from 'express';
import { validate, orderSchemas, restaurantSchemas } from '../middleware';
import { createRateLimiter } from '../middleware/rateLimiter';
import { authenticateRestaurant } from '../middleware/restaurantAuth';
import { uploadSingle } from '../middleware/upload';
import {
  deleteRestaurantAccount,
  deleteRestaurantAccountByPin,
  registerRestaurant,
  loginRestaurant,
  getRestaurantMe,
} from '../controllers/restaurant.controller';
import {
  getRestaurantCategories,
  getRestaurantProducts,
  getRestaurantDeliverySettings,
  getRestaurantTimeSlots,
  updateRestaurantFrontImage,
  createRestaurantOrder,
  getRestaurantCheckoutOrder,
  getRestaurantOrders,
} from '../controllers/restaurant.storefront.controller';

const router = Router();

// Cap registration + login attempts (public endpoints).
const registerLimiter = createRateLimiter(
  60 * 60 * 1000,
  10,
  'Too many registration attempts. Please try again later.',
  'restaurant-register'
);
const loginLimiter = createRateLimiter(
  15 * 60 * 1000,
  20,
  'Too many login attempts. Please try again later.',
  'restaurant-login'
);

router.post('/register', registerLimiter, validate(restaurantSchemas.register), registerRestaurant);
router.post('/login', loginLimiter, validate(restaurantSchemas.login), loginRestaurant);
router.post(
  '/delete-account-by-pin',
  loginLimiter,
  validate(restaurantSchemas.deleteAccountByPin),
  deleteRestaurantAccountByPin
);

// Restaurant-authed storefront + orders.
router.get('/me', authenticateRestaurant, getRestaurantMe);
router.post('/delete-account', authenticateRestaurant, deleteRestaurantAccount);
router.get('/categories', authenticateRestaurant, getRestaurantCategories);
router.get('/products', authenticateRestaurant, getRestaurantProducts);
router.get('/delivery', authenticateRestaurant, getRestaurantDeliverySettings);
router.get('/time-slots', authenticateRestaurant, getRestaurantTimeSlots);
router.post('/profile/front-image', authenticateRestaurant, ...uploadSingle('image', 'restaurants/front'), updateRestaurantFrontImage);
router.get('/orders', authenticateRestaurant, getRestaurantOrders);
router.get('/orders/checkout/:checkoutId', authenticateRestaurant, validate(orderSchemas.checkoutParam, 'params'), getRestaurantCheckoutOrder);
router.post('/orders', authenticateRestaurant, validate(restaurantSchemas.placeOrder), createRestaurantOrder);

export default router;
