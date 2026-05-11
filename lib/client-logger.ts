// lib/client-logger.ts

const isDev = process.env.NODE_ENV === "development";

export const clientLogger = {
  info: (message: string, data?: any) => {
    if (isDev) console.info(`📘 [INFO] ${message}`, data ? data : "");
  },

  debug: (message: string, data?: any) => {
    if (isDev) console.debug(`⚙️ [DEBUG] ${message}`, data ? data : "");
  },

  warn: (message: string | object, data?: any) => {
    if (isDev) console.warn(`⚠️ [WARN] ${message}`, data ? data : "");
  },

  error: (message: string, data?: any) => {
    console.error(`❌ [ERROR] ${message}`, data ? data : "");
  },
};
