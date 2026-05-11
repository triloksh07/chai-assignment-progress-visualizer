// lib/logger.ts

export interface LogMeta {
    [key: string]: unknown;
  }
  
  export interface ILogger {
    info(message: string, meta?: LogMeta): void;
    warn(message: string, meta?: LogMeta): void;
    error(message: string, meta?: LogMeta): void;
  }
  
  // Fallback for local development or if Axiom is removed
  class ConsoleLogger implements ILogger {
    info(message: string, meta?: LogMeta) {
      console.log(`[INFO] ${message}`, meta ?? '');
    }
    warn(message: string, meta?: LogMeta) {
      console.warn(`[WARN] ${message}`, meta ?? '');
    }
    error(message: string, meta?: LogMeta) {
      console.error(`[ERROR] ${message}`, meta ?? '');
    }
  }
  
  // The Axiom Transport
  class AxiomRequestLogger implements ILogger {
    constructor(private req: any) {}
    
    info(message: string, meta?: LogMeta) {
      this.req?.log?.info?.(message, meta);
    }
    warn(message: string, meta?: LogMeta) {
      this.req?.log?.warn?.(message, meta);
    }
    error(message: string, meta?: LogMeta) {
      this.req?.log?.error?.(message, meta);
    }
  }
  
  // The Factory: Routes use this to spawn a request-scoped logger
  export function createLogger(req?: unknown): ILogger {
    if (req && typeof req === 'object' && 'log' in req) {
      return new AxiomRequestLogger(req);
    }
    return new ConsoleLogger();
  }
  
  // Centralized error sanitizer to prevent leaking full stack traces in prod
  export function serializeError(error: unknown) {
    if (error instanceof Error) {
      return {
        message: error.message,
        name: error.name,
        stack: process.env.NODE_ENV === 'development' ? error.stack : undefined,
      };
    }
    return { error: String(error) };
  }