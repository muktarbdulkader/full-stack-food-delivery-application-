import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface JwtPayload {
  userId: string;
  role: string;
  roles?: string[];
  organizationId?: string;
  branchId?: string;
  sessionId?: string;
}

export const generateToken = (
  payload: JwtPayload,
  expiresIn?: string
): string => {
  const secret = env.jwtSecret;
  const exp = expiresIn || env.jwtExpiresIn;

  return jwt.sign(payload, secret, {
    expiresIn: exp as jwt.SignOptions['expiresIn'],
  });
};

export const generateStaffAccessToken = (payload: JwtPayload): string => {
  return generateToken(payload, process.env.STAFF_JWT_EXPIRES_IN || '2h');
};

export const verifyToken = (token: string): JwtPayload => {
  return jwt.verify(token, env.jwtSecret) as JwtPayload;
};
