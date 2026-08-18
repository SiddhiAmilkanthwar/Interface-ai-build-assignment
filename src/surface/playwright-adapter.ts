import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Target, LocatorStrategy } from "../capability/schema.js";

export interface SessionState {
  url: string;
  title: string;
  axTree: string;
  visibleText: string;
}

export class PlaywrightAdapter {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private _page: Page | null = null;
  private headed: boolean;

  constructor(headed = false) {
    this.headed = headed;
  }

  async launch(): Promise<void> {
    this.browser = await chromium.launch({ headless: !this.headed, slowMo: this.headed ? 100 : 0 });
    this.context = await this.browser.newContext();
    this._page = await this.context.newPage();
  }

  get page(): Page {
    if (!this._page) throw new Error("Session not started. Call launch() first.");
    return this._page;
  }

  async close(): Promise<void> {
    await this.context?.close();
    await this.browser?.close();
    this.browser = null;
    this.context = null;
    this._page = null;
  }

  // Navigate to a URL
  async navigate(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
  }

  // Get current page state as structured text (AX tree + visible text)
  async getState(): Promise<SessionState> {
    const url = this.page.url();
    const title = await this.page.title();
    const axTree = await this.getAxTreeText();
    const visibleText = await this.page.evaluate(() => document.body.innerText || "");
    return { url, title, axTree, visibleText };
  }

  // Serialised accessibility tree for LLM consumption
  async getAxTreeText(): Promise<string> {
    try {
      // page.ariaSnapshot() available in Playwright ≥1.47
      const snap = await (this.page as any).ariaSnapshot();
      return typeof snap === "string" ? snap : JSON.stringify(snap, null, 2);
    } catch {
      // Fallback: extract visible text from body
      return await this.page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    }
  }

  // Take a screenshot and return the file path
  async screenshot(outputPath: string): Promise<string> {
    await this.page.screenshot({ path: outputPath, fullPage: true });
    return outputPath;
  }

  // Resolve a Target to a Playwright locator (tries primary then each fallback)
  async resolveLocator(target: Target, timeoutMs = 5000) {
    const strategies = [target.primary, ...target.fallbacks];
    let lastError: Error | null = null;

    for (const strategy of strategies) {
      try {
        const loc = this.strategyToLocator(strategy);
        await loc.waitFor({ state: "visible", timeout: timeoutMs });
        return loc;
      } catch (err) {
        lastError = err as Error;
      }
    }
    throw new Error(
      `Could not resolve locator after trying ${strategies.length} strategies. Last error: ${lastError?.message}`
    );
  }

  private strategyToLocator(strategy: LocatorStrategy) {
    switch (strategy.strategy) {
      case "role":
        return this.page.getByRole(strategy.role as "button" | "link" | "textbox" | "combobox", {
          name: strategy.name,
        });
      case "label":
        return this.page.getByLabel(strategy.value, { exact: false });
      case "aria_label":
        return this.page.locator(`[aria-label="${strategy.value}"]`).or(
          this.page.getByLabel(strategy.value, { exact: false })
        ).first();
      case "text":
        return this.page.getByText(strategy.value, { exact: false });
      case "xpath":
        return this.page.locator(`xpath=${strategy.value}`);
      case "css":
        return this.page.locator(strategy.value);
      case "coords":
        // Coords fallback: click by position on the page
        return this.page.locator("body");
      default:
        throw new Error(`Unknown locator strategy`);
    }
  }

  // Click a target element — waits for any resulting navigation to settle
  async click(target: Target, timeoutMs = 10000): Promise<void> {
    const loc = await this.resolveLocator(target, timeoutMs);
    await loc.click({ timeout: timeoutMs });
    // Wait for any form-submission or link-click navigation to complete
    await this.page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
  }

  // Fill a text field
  async fill(target: Target, value: string, timeoutMs = 10000): Promise<void> {
    const loc = await this.resolveLocator(target, timeoutMs);
    await loc.fill(value, { timeout: timeoutMs });
  }

  // Extract text from an element
  async extract(target: Target, timeoutMs = 10000): Promise<string> {
    const loc = await this.resolveLocator(target, timeoutMs);
    return (await loc.textContent({ timeout: timeoutMs })) ?? "";
  }

  // Check if text is visible on the page
  async isTextPresent(text: string): Promise<boolean> {
    try {
      const bodyText = await this.page.evaluate(() => document.body?.innerText ?? "");
      return bodyText.toLowerCase().includes(text.toLowerCase());
    } catch {
      return false;
    }
  }

  // Check current URL contains a substring
  urlContains(substring: string): boolean {
    return this.page.url().includes(substring);
  }

  // Wait for a condition
  async waitForText(text: string, timeoutMs = 10000): Promise<void> {
    await this.page.waitForSelector(`text=${text}`, { timeout: timeoutMs });
  }

  async waitForUrl(substring: string, timeoutMs = 10000): Promise<void> {
    await this.page.waitForURL(`**${substring}**`, { timeout: timeoutMs });
  }

  async waitMs(ms: number): Promise<void> {
    await this.page.waitForTimeout(ms);
  }

  // Submit a form by pressing Enter on the currently focused element
  async pressEnter(): Promise<void> {
    await this.page.keyboard.press("Enter");
  }
}
