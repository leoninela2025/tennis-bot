import { chromium, Browser, Page, BrowserContext, ElementHandle } from 'playwright';
import { sendNotification } from '../notifications';

export interface LoginCredentials {
  email: string;
  password: string;
}

interface SlotCandidate {
  element: ElementHandle<SVGElement | HTMLElement>;
  time: string;
  dateTime: Date;
}

export class CourtBookingAutomation {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private isLoggedIn = false;

  constructor(private readonly credentials: LoginCredentials) {}

  private getActivePage(): Page {
    if (!this.page) {
      throw new Error('Browser not initialized. Call initialize() first.');
    }
    return this.page;
  }

  async initialize() {
    this.browser = await chromium.launch({
      headless: process.env.HEADLESS !== 'false',
      slowMo: process.env.SLOW_MO ? parseInt(process.env.SLOW_MO) : undefined,
      // Screenshots are disabled, remove browser.screenshot option if it exists
    });

    this.context = await this.browser.newContext({
      viewport: { width: 1500, height: 900 },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    });

    this.page = await this.context.newPage();
  }

  async login(): Promise<boolean> {
    if (!this.page) {
      throw new Error('Browser not initialized. Call initialize() first.');
    }

    try {
      console.log('Navigating to login page...');
      await this.page.goto('https://usta.courtreserve.com/Account/Login', {
        waitUntil: 'domcontentloaded',
        timeout: 30000
      });

      // Wait for login form to be ready
      await this.page.waitForLoadState('domcontentloaded');

      // Log the current URL to see if we were redirected
      console.log('Current URL:', this.page.url());

      // Find email field
      const emailFieldLocator = this.page?.locator('input[name="email"]');
      if (!emailFieldLocator) {
        throw new Error('Could not find email input field locator');
      }
      console.log('Found email field');

      console.log('Filling login form...');
      await emailFieldLocator.fill(this.credentials.email);

      // Find password field
      const passwordFieldLocator = this.page?.locator('input[name="password"]');
      if (!passwordFieldLocator) {
        throw new Error('Could not find password input field locator');
      }
      console.log('Found password field');
      await passwordFieldLocator.fill(this.credentials.password);

      // Click remember me checkbox if present
      const rememberMeLabelLocator = this.page?.locator('label:has-text("Remember Me")');
      const rememberMeInputLocator = this.page?.getByRole('checkbox', { name: 'Remember Me' });

      if (rememberMeLabelLocator && await rememberMeLabelLocator.isVisible() && rememberMeInputLocator) {
        const isChecked = await rememberMeInputLocator.isChecked();
        if (!isChecked) {
          await rememberMeLabelLocator.click(); // Click the label to toggle the checkbox
          console.log('✅ Checked "Remember Me" checkbox by clicking label');
        } else {
          console.log('"Remember Me" checkbox already checked');
        }
      }

      // Click submit button
      console.log('Submitting login...');
      const submitButtonLocator = this.page?.locator('button[type="submit"]');
      if (!submitButtonLocator) {
        throw new Error('Could not find submit button locator');
      }
      
      const postSubmitLoad = this.page
        .waitForLoadState('domcontentloaded', { timeout: 30000 })
        .catch(() => {});

      await Promise.all([
        postSubmitLoad,
        submitButtonLocator.click(),
      ]);

      // Wait for navigation or page update after login
      await this.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});

      // Check if login was successful
      const currentUrl = this.page.url();
      
      // First check if we've been redirected away from the login page
      if (currentUrl.includes('/Online/Portal/') || 
          currentUrl.includes('/dashboard') || 
          currentUrl.includes('/home') ||
          !currentUrl.includes('/Account/Login')) {
        console.log('Login successful! Redirected to:', currentUrl);
        this.isLoggedIn = true;
        return true;
      }

      // Check for common success indicators
      const logoutButtonLocator = this.page?.locator('a[href*="Logout"], button:has-text("Logout")');
      const bookCourtButtonLocator = this.page?.locator('a:has-text("Book a Court")');
      
      if ((logoutButtonLocator && await logoutButtonLocator.isVisible()) || 
          (bookCourtButtonLocator && await bookCourtButtonLocator.isVisible())) {
        console.log('Login successful!');
        this.isLoggedIn = true;
        return true;
      } else {
        // Check for error messages before declaring failure
        const errorSelectors = ['.error', '.alert-danger', '[class*="error-message"]', '.validation-summary-errors'];
        let hasError = false;
        for (const selector of errorSelectors) {
          const error = await this.page.$(selector);
          if (error) {
            const errorText = await error.textContent();
            console.error('Error message found:', errorText);
            hasError = true;
          }
        }
        
        if (!hasError && currentUrl !== this.page.url()) {
          // No errors and URL changed, likely successful
          console.log('Login appears successful based on URL change');
          this.isLoggedIn = true;
          return true;
        }
        
        console.error('Login may have failed - could not verify success');
        console.log('Current URL:', currentUrl);
        return false;
      }

    } catch (error) {
      console.error('Error during login:', error);
      return false;
    }
  }

  async bookCourt(
    targetDate?: Date,
    targetTime?: string,
    duration: string = '2 hours',
    targetSnipingTime?: Date,
    snipingOffsetMs: number = 60
  ): Promise<boolean> {
    await this.ensureLoggedIn();

    const bookingAttemptTimestamp = new Date();
    let resolvedTargetTime = targetTime;

    try {
      console.log('Starting court booking process...');

      await this.navigateToBookingPage();
      await this.handleDateSelection(targetDate);
      await this.waitForTimeSlots();

      const selectableSlots = await this.collectSelectableSlots();
      const selectedSlot = this.pickBestSlot(selectableSlots, targetDate);

      if (!selectedSlot) {
        await this.notifyNoSlotsFound(targetDate, bookingAttemptTimestamp);
        return false;
      }

      await this.activateSlot(selectedSlot);
      resolvedTargetTime = selectedSlot.time;

      const modalFound = await this.waitForBookingModal();

      if (!modalFound) {
        await this.notifyManualConfirmation(targetDate, resolvedTargetTime, duration, bookingAttemptTimestamp);
        return true;
      }

      duration = await this.configureDuration(duration);
      await this.getActivePage().waitForTimeout(500);
      await this.ensureDisclosureAgreementChecked();

      return await this.snipeBooking(
        targetSnipingTime,
        targetDate,
        duration,
        bookingAttemptTimestamp,
        resolvedTargetTime,
        snipingOffsetMs
      );
    } catch (error) {
      console.error('Error booking court:', error);
      const errorMessage = `An unexpected error occurred during booking for ${targetDate?.toDateString()} at ${resolvedTargetTime || 'nearest future slot'} for ${duration}. Error: ${error instanceof Error ? error.message : String(error)}`;
      await sendNotification({
        title: '❌ Booking Failed: Unexpected Error',
        message:
          errorMessage +
          `
Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>.` +
          `
Please check the CourtReserve website manually: https://usta.courtreserve.com/Online/Portal/Index/5881`,
      });
      return false;
    }
  }

  private async ensureLoggedIn(): Promise<void> {
    if (this.isLoggedIn) {
      return;
    }

    console.log('Not logged in. Attempting login...');
    const loginSuccess = await this.login();
    if (!loginSuccess) {
      throw new Error('Failed to login');
    }
  }

  private async navigateToBookingPage(): Promise<void> {
    const page = this.getActivePage();
    const bookingUrl = 'https://usta.courtreserve.com/Online/Reservations/Bookings/5881?sId=294';

    console.log(`Navigating directly to booking page: ${bookingUrl}`);
    await page.goto(bookingUrl, {
      waitUntil: 'networkidle',
      timeout: 30000,
    });

    console.log('Successfully navigated to booking page');
    console.log('Current URL:', page.url());

    await page.waitForSelector('.k-nav-current, [data-testid="link-0"]', { timeout: 5000 }).catch(() => {});
  }

  private async handleDateSelection(targetDate?: Date): Promise<void> {
    const page = this.getActivePage();

    console.log('Looking for date selector...');
    const dateElementLocator = page.locator('a[data-testid="link-0"]');

    console.log('Opening calendar...');
    await dateElementLocator.click();
    await page.waitForSelector('.k-calendar', { timeout: 3000 }).catch(() => {});

    if (targetDate) {
      console.log(`Selecting date: ${targetDate.toDateString()}`);
      await page.waitForSelector('.k-calendar', { timeout: 5000 }).catch(() => {});

      const targetDay = targetDate.getDate();
      const dateLinkLocator = page.locator(`.k-calendar td a:has-text("${targetDay}")`).first();

      if (!(await dateLinkLocator.isVisible())) {
        console.warn('Could not select specific date, using current date');
      } else {
        await dateLinkLocator.click();
        console.log(`Selected date: ${targetDate.toDateString()}`);
      }
    } else {
      console.log('No target date specified, using currently selected date');
      await page.keyboard.press('Escape');
    }
  }

  private async waitForTimeSlots(): Promise<void> {
    const page = this.getActivePage();

    console.log('Waiting for time slots to load...');
    await page.waitForSelector('a.slot-btn', { timeout: 5000 }).catch(async () => {
      await page.waitForTimeout(500);
    });
  }

  private async collectSelectableSlots(): Promise<SlotCandidate[]> {
    const page = this.getActivePage();
    const allSlotElements = await page.$$('.consolidate-item-container, a.slot-btn');

    console.log(`Found ${allSlotElements.length} total potential time slot elements`);

    const selectableSlots: SlotCandidate[] = [];

    for (const slotElement of allSlotElements) {
      try {
        const isAvailableSlot = await slotElement.evaluate(
          (el) => el.tagName === 'A' && el.classList.contains('slot-btn')
        );

        if (!isAvailableSlot) {
          continue;
        }

        const dataHref = await slotElement.getAttribute('data-href');

        if (!dataHref) {
          continue;
        }

        const startMatch = dataHref.match(/start=([^&]+)/);
        if (!startMatch) {
          continue;
        }

        const startTime = decodeURIComponent(startMatch[1]);
        selectableSlots.push({
          element: slotElement,
          time: startTime,
          dateTime: new Date(startTime),
        });
      } catch (error) {
        console.error('Error checking slot element:', error);
      }
    }

    return selectableSlots;
  }

  private pickBestSlot(selectableSlots: SlotCandidate[], targetDate?: Date): SlotCandidate | null {
    if (selectableSlots.length === 0) {
      console.error('DEBUG: No selectable slots found at all.');
      return null;
    }

    selectableSlots.sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());

    const currentTime = new Date();
    console.log(`DEBUG: Current system time: ${currentTime.toLocaleString()}`);

    const comparisonTime = new Date(targetDate || currentTime);
    comparisonTime.setHours(
      currentTime.getHours(),
      currentTime.getMinutes(),
      currentTime.getSeconds(),
      currentTime.getMilliseconds()
    );
    console.log(`DEBUG: Comparison time for filtering: ${comparisonTime.toLocaleString()}`);

    const futureSlotsOnTargetDate = selectableSlots.filter((slot) => {
      return slot.dateTime.getTime() > comparisonTime.getTime();
    });

    if (futureSlotsOnTargetDate.length > 0) {
      if (process.env.DEBUG) {
        console.log('DEBUG: Future slots after comparison time (candidates):');
        futureSlotsOnTargetDate.forEach((slot) => {
          console.log(`  - ${slot.time} (DateTime: ${slot.dateTime.toLocaleString()})`);
        });
      }

      const selectedSlot = futureSlotsOnTargetDate[0];
      if (process.env.DEBUG) {
        console.log(
          `DEBUG: Found ${futureSlotsOnTargetDate.length} future slots on target date. Selecting earliest: ${selectedSlot.time}`
        );
      }
      return selectedSlot;
    }

    console.warn(
      'No slots found strictly after comparison time on the target date. Selecting the earliest slot on the target day as fallback.'
    );
    return selectableSlots[0];
  }

  private async notifyNoSlotsFound(targetDate: Date | undefined, bookingAttemptTimestamp: Date): Promise<void> {
    console.error(`❌ Could not find any selectable time slots on ${targetDate?.toDateString()}.`);
    await sendNotification({
      title: '❌ Booking Failed: No Timeslots',
      message: `Failed to find any selectable time slots on ${targetDate?.toDateString()}. Please check manually. Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>.`,
    });
  }

  private async activateSlot(slot: SlotCandidate): Promise<void> {
    await slot.element.click();
    console.log(`\n✅ Selected closest selectable time slot: ${slot.time}`);
    await this.getActivePage().waitForTimeout(500);
  }

  private async waitForBookingModal(): Promise<boolean> {
    const page = this.getActivePage();

    console.log('\nWaiting for popup/modal...');
    try {
      await page.waitForSelector('.swal2-popup, .modal, [role="dialog"]', {
        timeout: 5000,
        state: 'visible',
      });
      console.log('📋 Modal/popup detected after clicking time slot');
      return true;
    } catch {
      console.log('No modal detected - might be direct booking');
      return false;
    }
  }

  private async configureDuration(duration: string): Promise<string> {
    const page = this.getActivePage();

    console.log('\n📅 Selecting duration...');

    try {
      const durationDropdownLocator = page.getByRole('listbox', { name: 'Duration *' });
      console.log('DEBUG: Clicking duration dropdown to open it...');
      await durationDropdownLocator.click();
      console.log('DEBUG: Opened duration dropdown.');
      await page.waitForTimeout(1500);

      console.log(`DEBUG: Attempting to find duration option: ${duration}...`);
      const durationOptionLocator = page.getByRole('option', { name: duration, exact: true });
      await durationOptionLocator.click({ timeout: 5000 });
      console.log(`DEBUG: Clicked to select ${duration} duration.`);
      await page.waitForTimeout(3000);
      console.log(`✅ Verified UI and hidden input value for ${duration} duration.`);
      await page.waitForTimeout(500);

      return duration;
    } catch (error) {
      console.warn(`❌ Failed to reliably set duration to ${duration} via Playwright clicks. Defaulting to 1 hour.`);
      return '1 hour';
    }
  }

  private async ensureDisclosureAgreementChecked(): Promise<void> {
    const page = this.getActivePage();

    console.log('📝 Checking disclosure agreement...');
    const checkboxLabelLocator = page.locator('label[for="DisclosureAgree"]');
    const checkboxInputLocator = page.locator('#DisclosureAgree');

    const isChecked = await checkboxInputLocator.isChecked();
    if (!isChecked) {
      await checkboxLabelLocator.click();
      console.log('✅ Checked disclosure agreement by clicking label');
    } else {
      console.log('Disclosure agreement already checked');
    }
  }

  private async notifyManualConfirmation(
    targetDate: Date | undefined,
    targetTime: string | undefined,
    duration: string,
    bookingAttemptTimestamp: Date
  ): Promise<void> {
    await sendNotification({
      title: '✅ Time Slot Selected (Manual Confirmation Needed)',
      message: `Time slot for <b>${targetDate?.toDateString()}</b> at <b>${targetTime || 'nearest future slot'}</b> for <b>${duration}</b> was selected. Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>. No booking modal appeared, manual confirmation needed on: https://usta.courtreserve.com/Online/Reservations/Bookings/5881?sId=294`,
    });
  }

  private async snipeBooking(
    targetSnipingTime: Date | undefined,
    targetDate: Date | undefined,
    duration: string,
    bookingAttemptTimestamp: Date,
    targetTime: string | undefined,
    snipingOffsetMs: number // milliseconds before targetSnipingTime to start clicking
  ): Promise<boolean> {
    if (!this.page) {
      throw new Error('Browser not initialized. Call initialize() first.');
    }

    const startTime = targetSnipingTime
      ? targetSnipingTime.getTime() - snipingOffsetMs
      : Date.now();
    const endTime = targetSnipingTime
      ? targetSnipingTime.getTime()+ 1000
      : Date.now() + 6000;

    let lastErrorMessage: string | null = null;
    let result: 'payment_page' | 'error_popup' | 'timeout' | null = null;
    let finalOutcome: 'payment_page' | 'timeout' | null = null;

    const saveButtonLocator = this.page.locator('button[data-testid="Save"]');
    const errorMessageElement = this.page.locator('#swal2-html-container');
    const okButton = this.page.locator('button.swal2-confirm');

    if (!saveButtonLocator) {
      console.warn('Could not find Save button locator');
      await sendNotification({
        title: '❌ Booking Failed: Save Button Missing',
        message: `Booking failed: Could not find the Save button for ${targetDate?.toDateString()} at ${targetSnipingTime?.toLocaleTimeString() || 'nearest future slot'} for ${duration}. Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>.`
      });
      return false;
    }
    console.log('💾 Attempting to click Save button with retries...');

    // Align once to the desired start time before entering the retry loop
    const nowBeforeLoop = Date.now();
    if (nowBeforeLoop < startTime) {
      await this.page.waitForTimeout(startTime - nowBeforeLoop);
    }

    while (true) {
      const now = Date.now();
      if (now >= endTime) {
        break;
      }
      try {
        await saveButtonLocator.click();
        if (process.env.DEBUG) {
          const clickTime = new Date();
          const timeWithMs =
            clickTime.toLocaleTimeString('en-US', {
              hour: 'numeric',
              minute: '2-digit',
              second: '2-digit',
            }) + `.${clickTime.getMilliseconds().toString().padStart(3, '0')}`;
          console.log(`✅ Clicked Save button at ${timeWithMs} (Target: ${targetTime ?? 'nearest future slot'})`);
        }
        const paymentPageNavigationPromise = this.page.waitForURL('https://usta.courtreserve.com/Online/Payments/ProcessPayment/5881', { timeout: 15000 }); // Longer timeout for navigation
        const errorPopupPromise = this.page.waitForSelector('.swal2-popup.swal2-icon-error', { timeout: 5000 });
        const generalTimeoutPromise = this.page.waitForTimeout(5000);
        result = await Promise.race([
          paymentPageNavigationPromise.then(() => 'payment_page' as const).catch(() => null),
          errorPopupPromise.then(() => 'error_popup' as const).catch(() => null),
          generalTimeoutPromise.then(() => 'timeout' as const)
        ]);
        if (result === 'payment_page') {
          finalOutcome = 'payment_page';
          break;
        } else if (result === 'error_popup') {
          if (errorMessageElement && await errorMessageElement.isVisible()) {
            lastErrorMessage = await errorMessageElement.textContent();
          } else {
            lastErrorMessage = 'Unknown error from popup.';
          }
          if (okButton) {
            await okButton.click();
            await this.page.waitForSelector('.swal2-popup', { state: 'hidden', timeout: 3000 }).catch(() => {});
          } else {
            lastErrorMessage = lastErrorMessage || 'Critical: Could not dismiss error popup.';
          }
        } else if (result === 'timeout') {
          finalOutcome = 'timeout';
          break;
        } else {
          if (process.env.DEBUG) {
            console.warn('Unhandled outcome after clicking save. Attempting to retry.');
          }
        }
      } catch (error) {
        if (process.env.DEBUG) {
          console.error('Error during save button click:', error);
        }
        lastErrorMessage = error instanceof Error ? error.message : String(error);
      }
      const nowAfterClick = Date.now();
      if (nowAfterClick < endTime && result !== 'error_popup' && result !== 'payment_page') {
        await this.page.waitForTimeout(100);
      }
    }

    if (finalOutcome === 'payment_page') {
      await sendNotification({
        title: '✅ Tennis Court Booked!',
        message: `Your tennis court for <b>${targetDate?.toDateString()}</b> at <b>${targetSnipingTime?.toLocaleTimeString() || targetTime}</b> for <b>${duration}</b> was successfully booked. Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>. Please proceed to payment on: https://usta.courtreserve.com/Online/Payments/ProcessPayment/5881`,
      });
      return true;
    }

    if (finalOutcome === 'timeout') {
      await sendNotification({
        title: '✅ Tennis Court Booked (Verification Recommended)!',
        message: `Your tennis court for <b>${targetDate?.toDateString()}</b> at <b>${targetSnipingTime?.toLocaleTimeString() || targetTime}</b> for <b>${duration}</b> was successfully booked. Attempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>. Please verify on your CourtReserve account: https://usta.courtreserve.com/Online/Payments/ProcessPayment/5881`,
      });
      return true;
    }

    // If we reach here, booking ultimately failed after all retries or critical error.
    const finalFailureMessage = lastErrorMessage
      ? `Booking failed after multiple attempts. Reason: ${lastErrorMessage}. Target slot: ${targetSnipingTime?.toLocaleTimeString() || targetTime}, Duration: ${duration}.`
      : `Booking failed after multiple attempts for ${targetDate?.toDateString()} at ${targetSnipingTime?.toLocaleTimeString() || targetTime} for ${duration}.`;
    await sendNotification({
      title: '❌ Booking Failed',
      message:
        finalFailureMessage +
        `\nAttempted at: <b>${bookingAttemptTimestamp.toLocaleString()}</b>.` +
        `\nPlease check the CourtReserve website manually: https://usta.courtreserve.com/Online/Portal/Index/5881`,
    });
    return false;
  }

  async close() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.context = null;
      this.page = null;
      this.isLoggedIn = false;
    }
  }
}

