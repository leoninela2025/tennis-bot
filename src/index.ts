import 'dotenv/config';
import { loadConfig } from './config';
import { Scheduler } from './scheduler';
import { initializeLogger } from './utils/logger'; // Import the logger

initializeLogger(); // Initialize the logger at the very start

const JOBS_CONFIG_PATH = process.env.JOBS_CONFIG_PATH || 'config/jobs.example.yaml';

async function main() {
  console.log(`Loading configuration from ${JOBS_CONFIG_PATH}`);
  const config = loadConfig(JOBS_CONFIG_PATH);
  
  const scheduler = new Scheduler(config.jobs);
  scheduler.start();

  console.log('Tennis bot started, scheduling jobs...');
}

main().catch((err) => {
  console.error('Fatal error', err);
  process.exit(1);
});
