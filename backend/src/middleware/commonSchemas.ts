// Field rules shared by the request schemas, and the sign-in code schemas
// (split out of validation.ts by job).
import Joi, { ObjectSchema } from 'joi';
import { isCodeEntryMode } from '../config/otpProvider';

// Common validation schemas
export const commonSchemas = {
  // UUID validation
  uuid: Joi.string().uuid(),
  
  // Phone number validation (Pakistani)
  phone: Joi.string().pattern(/^(\+92|0)[0-9]{10}$/).messages({
    'string.pattern.base': 'Phone number must be a valid Pakistani number (e.g., +923001234567 or 03001234567)',
  }),
  
  // Email validation
  email: Joi.string().email().lowercase().trim(),
  
  // Password validation
  password: Joi.string()
    .min(8)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .messages({
      'string.min': 'Password must be at least 8 characters',
      'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, and one number',
    }),
  
  // Name validation
  name: Joi.string().min(2).max(100).trim(),
  
  // Coordinate validation
  latitude: Joi.number().min(-90).max(90),
  longitude: Joi.number().min(-180).max(180),
  
  // Price validation
  price: Joi.number().min(0).max(999999.99),
  
  // Quantity validation
  quantity: Joi.number().integer().min(1).max(9999),
  
  // Pagination
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  
  // Sorting (clients send name_en/name_ur; the controller maps them to columns)
  sortBy: Joi.string().valid('created_at', 'price', 'name', 'name_en', 'name_ur', 'popularity'),
  sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
  
  // Search
  search: Joi.string().min(1).max(100).trim(),
};

export const otpCodeField = Joi.string().length(6).pattern(/^\d{6}$/).required().messages({
  'string.length': 'OTP must be exactly 6 digits',
  'string.pattern.base': 'OTP must contain only digits',
  'any.required': 'OTP code is required',
});

const idTokenField = Joi.string().min(100).messages({
  'string.min': 'Invalid verification token',
  'any.required': 'Verification token is required',
});

// In code-entry modes (bypass OR backend-generated OTP) clients send
// { phone, code }; an idToken is still accepted so app builds from the
// Firebase era keep working during the switch-over.
export function buildVerifyLoginSchema(): ObjectSchema {
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
    })
      .xor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
  });
}

// The pass handed out by /auth/verify-otp (sign-up and PIN reset only). When
// it is there it wins over a code sent along with it.
const verificationTokenField = Joi.string().max(2000);

export function buildVerifyRegisterSchema(): ObjectSchema {
  const profileFields = {
    full_name: commonSchemas.name.required(),
    email: commonSchemas.email,
    password: commonSchemas.password.optional(),
  };
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
      verificationToken: verificationTokenField,
      ...profileFields,
    })
      .or('code', 'idToken', 'verificationToken')
      .oxor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
    ...profileFields,
  });
}

export function buildResetPinConfirmSchema(): ObjectSchema {
  const newPinField = Joi.string().length(4).pattern(/^\d{4}$/).required().messages({
    'string.length': 'PIN must be exactly 4 digits',
    'string.pattern.base': 'PIN must contain only digits (0-9)',
  });
  if (isCodeEntryMode()) {
    return Joi.object({
      phone: commonSchemas.phone,
      code: otpCodeField.optional(),
      idToken: idTokenField,
      verificationToken: verificationTokenField,
      newPin: newPinField,
    })
      .or('code', 'idToken', 'verificationToken')
      .oxor('code', 'idToken')
      .with('code', 'phone');
  }
  return Joi.object({
    idToken: idTokenField.required(),
    newPin: newPinField,
  });
}
