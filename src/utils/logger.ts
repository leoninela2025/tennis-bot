import fs from 'node:fs';
import path from 'node:path';

const LOG_FILE_PATH = process.env.LOG_FILE_PATH || path.join(process.cwd(), 'app.log');

// Ensure the log directory exists
const logDir = path.dirname(LOG_FILE_PATH);
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const logStream = fs.createWriteStream(LOG_FILE_PATH, { flags: 'a' });

const originalConsole = { ...console };

export function initializeLogger() {
  const customConsole = {
    log: (...args: any[]) => {
      originalConsole.log(...args);
      logStream.write(`${new Date().toISOString()} - INFO: ${args.map(a => String(a)).join(' ')}\n`);
    },
    warn: (...args: any[]) => {
      originalConsole.warn(...args);
      logStream.write(`${new Date().toISOString()} - WARN: ${args.map(a => String(a)).join(' ')}\n`);
    },
    error: (...args: any[]) => {
      originalConsole.error(...args);
      logStream.write(`${new Date().toISOString()} - ERROR: ${args.map(a => String(a)).join(' ')}\n`);
    },
    info: (...args: any[]) => {
      originalConsole.info(...args);
      logStream.write(`${new Date().toISOString()} - INFO: ${args.map(a => String(a)).join(' ')}\n`);
    },
    debug: (...args: any[]) => {
      originalConsole.debug(...args);
      logStream.write(`${new Date().toISOString()} - DEBUG: ${args.map(a => String(a)).join(' ')}\n`);
    },
  };

  Object.assign(console, customConsole);
  originalConsole.log(`Logging to file: ${LOG_FILE_PATH}`);
}

// Optionally, handle process exit to ensure log stream is closed
process.on('exit', () => {
  logStream.end();
});
process.on('uncaughtException', (err) => {
  originalConsole.error('Uncaught Exception:', err);
  logStream.write(`${new Date().toISOString()} - FATAL: Uncaught Exception: ${err.message}\n${err.stack}\n`);
  logStream.end();
  process.exit(1);
});
process.on('unhandledRejection', (reason, promise) => {
  originalConsole.error('Unhandled Rejection at:', promise, 'reason:', reason);
  logStream.write(`${new Date().toISOString()} - FATAL: Unhandled Rejection: ${reason}\n`);
  logStream.end();
  process.exit(1);
});
