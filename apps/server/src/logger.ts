import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: 'testmind-server' },
  redact: {
    paths: [
      'req.headers.authorization',
      'password',
      '*.password',
      '*.apiKey',
      '*.value',
      '*.refreshToken',
      '*.accessToken',
    ],
    censor: '[REDACTED]',
  },
});
