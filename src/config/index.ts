import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';

const jobSchema = z.object({
  name: z.string(),
  date: z.string().optional(),
  startTime: z.string().optional(),
  durationString: z.string().optional(),
  notify: z.boolean().default(false),
  booking_window: z
    .object({
      start_datetime: z.string(),
      end_datetime: z.string(),
    })
    .optional(),
  snipe_early_start_minutes: z.number().int().positive().optional().default(1),
  timezone_offset: z.string().optional().default('-05:00'), // New field with default for New York EST
  // How many milliseconds before the target sniping time to start clicking "Save"
  sniping_offset_ms: z.number().int().nonnegative().optional().default(60),
});

const configSchema = z.object({
  jobs: z.array(jobSchema),
});

export type JobConfig = z.infer<typeof jobSchema>;
export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(filePath: string): AppConfig {
  const raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  const parsed = YAML.parse(raw);
  return configSchema.parse(parsed);
}
