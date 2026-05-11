// lib/logger.ts

/**
 * @depricate
 *import pino from "pino";
 *import { deprecate } from "util";
 *
 *const isDev = process.env.NODE_ENV === "development";
 *
 *export const logger = pino({
 *  level: process.env.LOG_LEVEL || "info",
 *  // Use pino-pretty in development for readable logs,
 *  // but use raw JSON in production (Vercel) for better log parsing.
 *  ...(isDev && {
 *    transport: {
 *      target: "pino-pretty",
 *      options: {
 *        colorize: true,
 *        translateTime: "SYS:standard",
 *      },
 *    },
 *  }),
 *});
 */
