// ============================================================================
// JWT UNIT TESTS
// Tests: Token generation, validation, expiry, payload structure
// ============================================================================

import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  generateTokenPair,
  generateAdminTokenPair,
  generateSocketToken,
  verifySocketToken,
  decodeToken,
  getTokenExpiry,
} from '@/config/jwt';

describe('JWT Token Management', () => {
  const mockUserId = 'user-123';
  const mockPhone = '+923001234567';
  const mockRole = 'customer';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ============================================================================
  describe('generateAccessToken', () => {
    it('should generate a valid access token', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3); // JWT header.payload.signature format
    });

    it('should include correct payload in access token', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const decoded = jwt.decode(token) as any;

      expect(decoded.userId).toBe(mockUserId);
      expect(decoded.phone).toBe(mockPhone);
      expect(decoded.role).toBe(mockRole);
    });

    it('should set expiration on access token', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const decoded = jwt.decode(token) as any;

      expect(decoded.exp).toBeDefined();
      expect(decoded.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it('should generate different tokens for different users', () => {
      const token1 = generateAccessToken('user-1', '+923001111111', 'customer' as any);
      const token2 = generateAccessToken('user-2', '+923002222222', 'admin' as any);

      expect(token1).not.toBe(token2);

      const decoded1 = jwt.decode(token1) as any;
      const decoded2 = jwt.decode(token2) as any;

      expect(decoded1.userId).toBe('user-1');
      expect(decoded2.userId).toBe('user-2');
    });
  });

  // ============================================================================
  describe('generateRefreshToken', () => {
    it('should generate a valid refresh token', () => {
      const token = generateRefreshToken(mockUserId, mockPhone, mockRole as any);

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3);
    });

    it('should include refresh type in payload', () => {
      const token = generateRefreshToken(mockUserId, mockPhone, mockRole as any);
      const decoded = jwt.decode(token) as any;

      expect(decoded.type).toBe('refresh');
      expect(decoded.userId).toBe(mockUserId);
    });

    it('should have longer expiry than access token', () => {
      const accessToken = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const refreshToken = generateRefreshToken(mockUserId, mockPhone, mockRole as any);

      const accessDecoded = jwt.decode(accessToken) as any;
      const refreshDecoded = jwt.decode(refreshToken) as any;

      expect(refreshDecoded.exp).toBeGreaterThan(accessDecoded.exp);
    });
  });

  // ============================================================================
  describe('verifyAccessToken', () => {
    it('should verify a valid access token', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const payload = verifyAccessToken(token);

      expect(payload.userId).toBe(mockUserId);
      expect(payload.phone).toBe(mockPhone);
      expect(payload.role).toBe(mockRole);
    });

    it('should throw error for expired token', () => {
      const expiredToken = jwt.sign(
        { userId: mockUserId, phone: mockPhone, role: mockRole },
        process.env.JWT_SECRET!,
        { expiresIn: '-1s' }
      );

      expect(() => {
        verifyAccessToken(expiredToken);
      }).toThrow(jwt.TokenExpiredError);
    });

    it('should throw error for invalid signature', () => {
      const token = jwt.sign(
        { userId: mockUserId, phone: mockPhone, role: mockRole },
        'wrong-secret'
      );

      expect(() => {
        verifyAccessToken(token);
      }).toThrow(jwt.JsonWebTokenError);
    });

    it('should throw error for malformed token', () => {
      expect(() => {
        verifyAccessToken('not-a-valid-token');
      }).toThrow();
    });

    it('should throw error for empty token', () => {
      expect(() => {
        verifyAccessToken('');
      }).toThrow();
    });
  });

  // ============================================================================
  describe('verifyRefreshToken', () => {
    it('should verify a valid refresh token', () => {
      const token = generateRefreshToken(mockUserId, mockPhone, mockRole as any);
      const payload = verifyRefreshToken(token);

      expect(payload.userId).toBe(mockUserId);
      expect(payload.type).toBe('refresh');
    });

    it('should throw error for access token used as refresh token', () => {
      const accessToken = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      expect(() => verifyRefreshToken(accessToken)).toThrow();
    });

    it('should throw error for expired refresh token', () => {
      const expiredToken = jwt.sign(
        { userId: mockUserId, phone: mockPhone, role: mockRole, type: 'refresh' },
        process.env.JWT_REFRESH_SECRET!,
        { expiresIn: '-1s' }
      );

      expect(() => {
        verifyRefreshToken(expiredToken);
      }).toThrow(jwt.TokenExpiredError);
    });
  });

  // ============================================================================
  describe('generateTokenPair', () => {
    it('should generate both access and refresh tokens', () => {
      const tokens = generateTokenPair(mockUserId, mockPhone, mockRole as any);

      expect(tokens.accessToken).toBeDefined();
      expect(tokens.refreshToken).toBeDefined();
      expect(tokens.expiresIn).toBeDefined();
      expect(tokens.refreshExpiresIn).toBeDefined();
    });

    it('should have different tokens in the pair', () => {
      const tokens = generateTokenPair(mockUserId, mockPhone, mockRole as any);

      expect(tokens.accessToken).not.toBe(tokens.refreshToken);
    });

    it('should include expiry information', () => {
      const tokens = generateTokenPair(mockUserId, mockPhone, mockRole as any);

      expect(tokens.expiresIn).toBe('15m');
      expect(tokens.refreshExpiresIn).toBe('7d');
    });

    it('should generate tokens with matching user info', () => {
      const tokens = generateTokenPair(mockUserId, mockPhone, mockRole as any);

      const accessDecoded = jwt.decode(tokens.accessToken) as any;
      const refreshDecoded = jwt.decode(tokens.refreshToken) as any;

      expect(accessDecoded.userId).toBe(refreshDecoded.userId);
      expect(accessDecoded.phone).toBe(refreshDecoded.phone);
      expect(accessDecoded.role).toBe(refreshDecoded.role);
    });
  });

  // ============================================================================
  describe('decodeToken', () => {
    it('should decode token without verification', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const decoded = decodeToken(token);

      expect(decoded).not.toBeNull();
      expect(decoded!.userId).toBe(mockUserId);
      expect(decoded!.phone).toBe(mockPhone);
    });

    it('should decode token with wrong secret (no verification)', () => {
      const token = jwt.sign(
        { userId: mockUserId },
        'any-secret'
      );

      const decoded = decodeToken(token);
      expect(decoded).not.toBeNull();
      expect(decoded!.userId).toBe(mockUserId);
    });

    it('should return null for invalid token string', () => {
      const decoded = decodeToken('definitely-not-a-token');
      expect(decoded).toBeNull();
    });
  });

  // ============================================================================
  describe('getTokenExpiry', () => {
    it('should return expiry times in seconds', () => {
      const expiry = getTokenExpiry();

      expect(expiry.accessTokenExpiry).toBeDefined();
      expect(expiry.refreshTokenExpiry).toBeDefined();
      expect(typeof expiry.accessTokenExpiry).toBe('number');
      expect(typeof expiry.refreshTokenExpiry).toBe('number');
    });

    it('should have refresh token expiry longer than access token', () => {
      const expiry = getTokenExpiry();

      // 7 days in seconds vs 15 minutes in seconds
      expect(expiry.refreshTokenExpiry).toBeGreaterThan(expiry.accessTokenExpiry);
      expect(expiry.refreshTokenExpiry).toBe(7 * 24 * 60 * 60);
      expect(expiry.accessTokenExpiry).toBe(15 * 60);
    });
  });

  // ============================================================================
  describe('Token Security', () => {
    it('should not contain sensitive data in payload', () => {
      const token = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      const decoded = jwt.decode(token) as any;

      expect(decoded.password).toBeUndefined();
      expect(decoded.password_hash).toBeUndefined();
      expect(decoded.secret).toBeUndefined();
    });

    it('should generate unique tokens each time (jti or timestamp)', async () => {
      const token1 = generateAccessToken(mockUserId, mockPhone, mockRole as any);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const token2 = generateAccessToken(mockUserId, mockPhone, mockRole as any);

      expect(token1).not.toBe(token2);
    });

    it('should handle all valid user roles', () => {
      const roles = ['customer', 'admin', 'super_admin', 'rider'];

      for (const role of roles) {
        const token = generateAccessToken(mockUserId, mockPhone, role as any);
        const decoded = jwt.decode(token) as any;
        expect(decoded.role).toBe(role);
      }
    });
  });

  // ============================================================================
  describe('only HS256, and a refresh token is never an access token', () => {
    const secret = process.env.JWT_SECRET as string;

    it('refuses a token signed with another algorithm even with the right secret', () => {
      const hs512 = jwt.sign({ userId: mockUserId, phone: mockPhone, role: 'admin', scope: 'admin' }, secret, { algorithm: 'HS512' });
      expect(() => verifyAccessToken(hs512)).toThrow();
    });

    it('refuses an unsigned (alg none) token', () => {
      const none = jwt.sign({ userId: mockUserId, phone: mockPhone, role: 'super_admin', scope: 'admin' }, '', { algorithm: 'none' });
      expect(() => verifyAccessToken(none)).toThrow();
    });

    it('refuses a refresh-type token signed with the access secret', () => {
      const t = jwt.sign({ userId: mockUserId, phone: mockPhone, role: 'customer', type: 'refresh' }, secret);
      expect(() => verifyAccessToken(t)).toThrow(/Portal tokens|not valid/);
    });
  });
  // ============================================================================
  // Security check S1 (8 Dec 2026): the customer sign-in used to hand out full
  // admin tokens. An admin / super-admin token is now valid only when the admin
  // sign-in stamped scope 'admin' on it.
  describe('admin tokens must come from the admin sign-in', () => {
    const secret = process.env.JWT_SECRET as string;

    it.each(['admin', 'super_admin'])('refuses a %s token without the admin scope', (role) => {
      const plain = generateAccessToken(mockUserId, mockPhone, role as any);
      expect(() => verifyAccessToken(plain)).toThrow(/admin panel/);
      const forged = jwt.sign({ userId: mockUserId, phone: mockPhone, role, scope: 'customer' }, secret);
      expect(() => verifyAccessToken(forged)).toThrow(/admin panel/);
    });

    it('accepts the admin sign-in pair and stamps the scope on both tokens', () => {
      const pair = generateAdminTokenPair(mockUserId, mockPhone, 'super_admin' as any);
      expect(verifyAccessToken(pair.accessToken).scope).toBe('admin');
      expect((jwt.decode(pair.refreshToken) as any).scope).toBe('admin');
    });

    it('leaves customer and rider tokens alone', () => {
      for (const role of ['customer', 'rider']) {
        expect(verifyAccessToken(generateAccessToken(mockUserId, mockPhone, role as any)).role).toBe(role);
      }
    });

    it('applies the same rule to socket tokens', () => {
      expect(() => verifySocketToken(generateSocketToken(mockUserId, mockPhone, 'admin' as any))).toThrow(/admin panel/);
      expect(verifySocketToken(generateSocketToken(mockUserId, mockPhone, 'admin' as any, 'admin')).role).toBe('admin');
      expect(verifySocketToken(generateSocketToken(mockUserId, mockPhone, 'customer' as any)).role).toBe('customer');
    });
  });
});
