import cron from 'node-cron';
import { JobConfig } from '../config';
import { CourtBookingAutomation } from '../automation/booking';

export class Scheduler {
  constructor(private readonly jobConfigs: JobConfig[]) {}

  private _calculateSnipingTimes(start: Date, end: Date): Date[] {
    const snipingTimes: Date[] = [];
    let current = new Date(start);
    current.setSeconds(0);
    current.setMilliseconds(0);

    // If the start time is not on a whole or half hour, advance it to the next.
    if (current.getMinutes() > 0 && current.getMinutes() < 30) {
      current.setMinutes(30);
    } else if (current.getMinutes() > 30) {
      current.setHours(current.getHours() + 1);
      current.setMinutes(0);
    }

    // Ensure we don't start before the actual start date, and adjust to the nearest whole/half hour if needed.
    if (current < start) {
        let temp = new Date(start);
        temp.setSeconds(0);
        temp.setMilliseconds(0);
        if (temp.getMinutes() > 0 && temp.getMinutes() < 30) {
          temp.setMinutes(30);
        } else if (temp.getMinutes() > 30) {
          temp.setHours(temp.getHours() + 1);
          temp.setMinutes(0);
        }
        current = temp;
    }

    while (current.getTime() <= end.getTime()) {
      snipingTimes.push(new Date(current));
      current.setMinutes(current.getMinutes() + 30);
    }
    return snipingTimes;
  }

  start() {
    for (const jobConfig of this.jobConfigs) {
      if (jobConfig.booking_window) {
        const { start_datetime, end_datetime } = jobConfig.booking_window;
        console.log(`start_datetime: ${start_datetime}`);
        console.log(`end_datetime: ${end_datetime}`);
        const snipeEarlyStartMinutes = jobConfig.snipe_early_start_minutes ?? 1;
        const timezoneOffset = jobConfig.timezone_offset ?? '-05:00'; // Use configured offset or default
        const snipingOffsetMs = jobConfig.sniping_offset_ms ?? 60;

        // Append timezone offset to the ISO string to ensure correct Date object interpretation
        const start = new Date(`${start_datetime}${timezoneOffset}`);
        const end = new Date(`${end_datetime}${timezoneOffset}`);

        const targetSnipingTimes = this._calculateSnipingTimes(start, end);
        // console.log(`targetSnipingTimes: ${targetSnipingTimes}`);

        for (const targetSnipingTime of targetSnipingTimes) {
          const scheduleTime = new Date(targetSnipingTime.getTime() - snipeEarlyStartMinutes * 60 * 1000);

          const cronMinute = scheduleTime.getMinutes();
          const cronHour = scheduleTime.getHours();
          const cronDayOfMonth = scheduleTime.getDate();
          const cronMonth = scheduleTime.getMonth() + 1; // Month is 0-indexed

          const cronPattern = `${cronMinute} ${cronHour} ${cronDayOfMonth} ${cronMonth} *`;

          console.log(`Scheduling ${jobConfig.name} to start at ${scheduleTime.toLocaleString()} for sniping at ${targetSnipingTime.toLocaleString()} with cron pattern: ${cronPattern}`);

          cron.schedule(cronPattern, async () => {
            console.log(`Executing job ${jobConfig.name} for sniping at ${targetSnipingTime.toISOString()}`);
            const email = process.env.USTA_EMAIL;
            const password = process.env.USTA_PASSWORD;

            if (!email || !password) {
              console.error('Missing USTA_EMAIL or USTA_PASSWORD environment variables for scheduled job.');
              return;
            }

            const automation = new CourtBookingAutomation({ email, password });
            try {
              await automation.initialize();
              // Calculate the actual booking target date (2 days after sniping time)
              const bookingTargetDate = new Date(targetSnipingTime);
              bookingTargetDate.setDate(bookingTargetDate.getDate() + 2);

              // Pass bookingTargetDate as targetDate to the bookCourt method
              const success = await automation.bookCourt(
                bookingTargetDate,
                undefined,
                jobConfig.durationString,
                targetSnipingTime,
                snipingOffsetMs
              );
              if (success) {
                console.log(`Job ${jobConfig.name} completed successfully for ${targetSnipingTime.toLocaleString()}`);
              } else {
                console.error(`Job ${jobConfig.name} failed for ${targetSnipingTime.toLocaleString()}`);
              }
            } catch (error) {
              console.error(`Error executing job ${jobConfig.name} for ${targetSnipingTime.toLocaleString()}:`, error);
            } finally {
              await automation.close();
            }
          });
        }
      } else {
        // Handle regular jobs (without booking_window) if they exist
        if (jobConfig.date && jobConfig.startTime) {
          const [hour, minute] = jobConfig.startTime.split(':').map(Number);
          const [year, month, day] = jobConfig.date.split('-').map(Number);
          const runAt = new Date(year, month - 1, day, hour, minute);

          const cronMinute = runAt.getMinutes();
          const cronHour = runAt.getHours();
          const cronDayOfMonth = runAt.getDate();
          const cronMonth = runAt.getMonth() + 1;

          const cronPattern = `${cronMinute} ${cronHour} ${cronDayOfMonth} ${cronMonth} *`;
          console.log(`Scheduling regular job ${jobConfig.name} at ${runAt.toISOString()} with cron pattern: ${cronPattern}`);
          cron.schedule(cronPattern, async () => {
            console.log(`Executing regular job ${jobConfig.name}`);
            const email = process.env.USTA_EMAIL;
            const password = process.env.USTA_PASSWORD;

            if (!email || !password) {
              console.error('Missing USTA_EMAIL or USTA_PASSWORD environment variables for scheduled job.');
              return;
            }

            const automation = new CourtBookingAutomation({ email, password });
            try {
              await automation.initialize();
              const success = await automation.bookCourt(runAt, jobConfig.startTime, jobConfig.durationString ? `${jobConfig.durationString} minutes` : undefined);
              if (success) {
                console.log(`Regular job ${jobConfig.name} completed successfully.`);
              } else {
                console.error(`Regular job ${jobConfig.name} failed.`);
              }
            } catch (error) {
              console.error(`Error executing regular job ${jobConfig.name}:`, error);
            } finally {
              await automation.close();
            }
          });
        } else {
          console.warn(`Job ${jobConfig.name} does not have booking_window or sufficient details for scheduling.`);
        }
      }
    }
  }
}
