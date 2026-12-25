// Sign-in and registration shapes.
import type { User } from './index';

export interface LoginCredentials {
  phone: string;
  password?: string;
}

export interface AuthResponse {
  user: User;
  tokens: {
    accessToken: string;
    refreshToken: string;
    expiresIn: string;
    refreshExpiresIn: string;
  };
}

export interface OtpVerification {
  phone: string;
  otp: string;
}

export interface RegisterData {
  name: string;
  phone: string;
  email?: string;
}
