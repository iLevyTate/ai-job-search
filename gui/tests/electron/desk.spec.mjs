import { test, expect } from "@playwright/test";
import { _electron as electron } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GUI = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Minimal Word document with two paragraphs of fictional résumé text.
const resumeDocx = Buffer.from(
  "UEsDBBQAAAAIACCqil2fj7T8lwAAANkAAAARAAAAd29yZC9kb2N1bWVudC54bWxsj8EKwjAQRH8l9APc4sFDqL15EfyINV3TQHYTNpHUv5cURA9e3sAwwzBTs0tyTyapZuMoxbbzsNaaLUBxKzGWQ8okG8dHUsZaDkk9tKRL1uSolCCeIxzH8QSMQYZ5avaellfX3KEddb4iBzKXDTlHmqBbnbpzD/6mb+jWIGQioUoQb0h8ECL904TPIHzPzG8AAAD//wMAUEsBAhQAFAAAAAgAIKqKXZ+PtPyXAAAA2QAAABEAAAAAAAAAAAAAAAAAAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAAMYAAAAAAA==",
  "base64",
);

test.describe("Job Search Desk", () => {
  test("a new user can connect Claude, add a résumé, and open search results", async ({}, testInfo) => {
    const home = testInfo.outputPath("home");
    const documents = join(home, "Documents");
    const starter = join(documents, "Job Search Desk");
    const demo = join(home, "demo");
    await mkdir(join(starter, "gui"), { recursive: true });
    await writeFile(join(starter, "AGENTS.md"), "# Test workspace");
    await writeFile(join(starter, "gui", "server.mjs"), "");
    const claude = join(home, "claude.mjs");
    await writeFile(claude, 'console.log(JSON.stringify({ loggedIn: true }));');
    const executablePath = process.env.JOB_SEARCH_E2E_EXECUTABLE;
    const app = await electron.launch({
      executablePath,
      args: [...(executablePath ? [] : [GUI]), "--first-run", `--user-data-dir=${join(home, "electron")}`],
      env: {
        ...process.env,
        APPDATA: home,
        XDG_CONFIG_HOME: home,
        CLAUDE_BIN: claude,
        JOB_SEARCH_DEMO: "1",
        JOB_SEARCH_DEMO_ROOT: demo,
        JOB_SEARCH_CLAUDE_CHROME: "0",
      },
    });
    try {
      const window = await app.firstWindow();
      await app.evaluate(({ app }, path) => app.setPath("documents", path), documents);
      let signedIn = false;
      let loginAttempts = 0;
      let healthChecks = 0;
      await window.route("**/auth/status", (route) => route.fulfill({
        json: { installed: ++healthChecks > 1, loggedIn: signedIn },
      }));
      await window.addInitScript(() => {
        const NativeEventSource = globalThis.EventSource;
        globalThis.EventSource = class extends NativeEventSource {
          constructor(...args) {
            super(...args);
            globalThis.testDeskEvents = this;
          }
        };
      });
      await window.route("**/auth/login", async (route) => {
        if (++loginAttempts === 1) {
          await route.fulfill({ json: { opened: false } });
          return;
        }
        signedIn = true;
        // Exercise fast completion before the login request has returned.
        await window.evaluate(() => globalThis.testDeskEvents.dispatchEvent(new MessageEvent("auth-done", {
          data: JSON.stringify({ kind: "login", ok: true, health: { installed: true, loggedIn: true } }),
        })));
        await route.fulfill({ json: { opened: true } });
      });
      await window.route("**/progress", async (route) => {
        const response = await route.fetch();
        const progress = await response.json();
        await route.fulfill({ response, json: {
          ...progress,
          resumeNames: progress.resumeNames.filter((name) => name !== "Alex_Rivera_Resume.txt"),
        } });
      });
      await window.route("**/auth/cancel", (route) => route.fulfill({ json: { ok: true } }));
      let searches = 0;
      await window.route("**/send", async (route) => {
        if (++searches === 1) {
          const file = join(demo, "job_scraper", "seen_jobs.json");
          const data = JSON.parse(await readFile(file, "utf8"));
          data.seen["https://jobs.example.com/new-match"] = {
            title: "Staff Machine Learning Engineer", company: "First Search Match", status: "new",
          };
          await writeFile(file, JSON.stringify(data));
        }
        if (searches === 3) {
          await route.fulfill({ status: 409, json: { error: "busy" } });
          return;
        }
        await route.continue();
      });

      const signIn = window.getByRole("button", { name: "Sign in to Claude Code" });
      const started = Date.now();
      let tools = "not requested";
      window.on("request", (req) => {
        if (new URL(req.url()).pathname === "/tools") tools = "pending";
      });
      window.on("response", (res) => {
        if (new URL(res.url()).pathname === "/tools") tools = res.status();
      });
      try {
        await window.getByRole("button", { name: /Start a new job search/ }).click();
        await expect(signIn).toBeEnabled();
      } catch (error) {
        // Keep the launch URL, local paths and any account data out of the CI log.
        const state = await window.evaluate(() => ({
          page: location.protocol === "file:" ? "setup" : "desk",
          ready: document.readyState,
          hasBridge: Boolean(window.deskApp),
          gateHidden: document.querySelector("#gate")?.hidden,
          actionDisabled: document.querySelector("#gate-action")?.disabled,
        })).catch(() => null);
        console.error("Desk first launch", { elapsedMs: Date.now() - started, tools, healthChecks, loginAttempts, state });
        throw error;
      }
      expect(loginAttempts).toBe(0);
      await signIn.click();
      await expect(window.locator("#gate")).toContainText("couldn’t open");
      await window.getByRole("button", { name: "Try again" }).click();
      await expect(window.locator("#gate")).toBeHidden();
      const largerText = window.getByRole("button", { name: "Larger text" });
      await largerText.click();
      await expect(largerText).toHaveAttribute("aria-pressed", "true");
      await expect(window.locator("html")).toHaveCSS("font-size", "20px");
      await window.getByRole("button", { name: "Find jobs", exact: true }).click();

      const form = window.getByRole("dialog", { name: "Find jobs" });
      await expect(form).toBeVisible();
      const resume = form.locator('input[type="file"]');
      const submit = form.getByRole("button", { name: "Search for jobs" });
      const viewport = window.viewportSize();
      await window.setViewportSize({ width: 800, height: 640 });
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport();
      await window.setViewportSize(viewport || { width: 1280, height: 860 });
      await expect(resume).toHaveAttribute("required", "");
      await submit.click();
      await expect(form.getByRole("alert")).toContainText("Add a résumé");
      await expect(resume).toBeFocused();
      await form.getByLabel("What kind of job do you want?").fill("Staff Machine Learning Engineer");
      await form.getByLabel("Where should we look?").fill("Remote in the US");
      await resume.setInputFiles({ name: "wrong.zip", mimeType: "application/zip", buffer: Buffer.from("wrong file") });
      await submit.click();
      await expect(form.getByRole("alert")).toContainText("Choose a PDF");

      await resume.setInputFiles({ name: "Damaged.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a PDF") });
      await submit.click();
      await expect(form.getByRole("alert")).toContainText("Desk couldn’t read that PDF");

      const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      await resume.setInputFiles({ name: "Damaged.docx", mimeType, buffer: Buffer.from("not a Word document") });
      await submit.click();
      await expect(form.getByRole("alert")).toContainText("Desk couldn’t read that Word file");

      await resume.setInputFiles({ name: "Jamie-Resume.docx", mimeType, buffer: resumeDocx });
      await submit.click();
      await expect(form).toBeHidden();
      await expect(window.locator("#panel-chat")).toContainText("Remote in the US");
      expect(await readFile(join(demo, "documents", "cv", "Jamie-Resume.txt"), "utf8")).toBe("Jamie Example\n\nMachine learning engineer");
      await window.getByRole("button", { name: "View job results" }).click();
      await expect(window.locator("#panel-jobs")).toContainText("First Search Match");
      await expect(window.locator("#panel-jobs")).not.toContainText("Cove Systems");
      await window.getByRole("button", { name: "Show all saved jobs" }).click();
      await expect(window.locator("#panel-jobs")).toContainText("Cove Systems");
      await window.locator('.steps [data-action="scrape"]').click();
      await form.getByLabel("Or use a saved résumé").selectOption("Jamie-Resume.txt");
      await submit.click();
      await expect(window.locator("#search-outcome")).toContainText("No new matches");
      await expect(window.getByRole("button", { name: "View job results" })).toBeHidden();

      await window.getByRole("button", { name: "Search again" }).click();
      await submit.click();
      await expect(form.getByRole("alert")).toContainText(/finish|working/i);
      await expect(form.getByLabel("What kind of job do you want?")).toHaveValue("Staff Machine Learning Engineer");
      await submit.click();
      await expect(form).toBeHidden();
      await window.locator("#stop").click();
      await expect(window.locator("#search-outcome")).toContainText("Search stopped");
      await expect(window.getByRole("button", { name: "View job results" })).toBeHidden();

      await window.getByRole("button", { name: "Search again" }).click();
      await submit.click();
      await expect(form).toBeHidden();
      window.once("dialog", (dialog) => dialog.accept());
      await window.getByRole("button", { name: "New chat" }).click();
      await expect(window.locator("#search-outcome")).toBeHidden();
      await expect(window.locator("#status")).toHaveText("Ready");
      await window.locator('.steps [data-action="scrape"]').click();
      await submit.click();
      await expect(form).toBeHidden();
      await expect(window.locator("#search-outcome")).toContainText("No new matches");

      await window.getByRole("tab", { name: "Files", exact: true }).click();
      await expect(window.getByRole("heading", { name: "No generated files yet" })).toBeVisible();
      await window.getByRole("button", { name: "Browse jobs" }).click();
      await expect(window.getByRole("tab", { name: "Jobs", exact: true })).toBeFocused();
      await window.getByRole("tab", { name: "Applications", exact: true }).click();
      await expect(window.locator("#panel-applications").getByRole("button", { name: "Résumé" }).first()).toBeVisible();
      await window.reload();
      await expect(largerText).toHaveAttribute("aria-pressed", "true");
      await window.locator('.steps [data-action="scrape"]').click();
      await expect(form.getByLabel("What kind of job do you want?")).toHaveValue("Staff Machine Learning Engineer");
      await expect(form.getByLabel("Where should we look?")).toHaveValue("Remote in the US");
    } finally {
      await app.close();
    }
  });

  test("Open CLI remains available when Electron can launch", async ({}, testInfo) => {
    let app;
    try {
      app = await electron.launch({
        args: [GUI, "--first-run"],
        env: {
          ...process.env,
          JOB_SEARCH_FORCE_FIRST_RUN: "1",
          JOB_SEARCH_GUI_NO_BROWSER: "1",
        },
      });
    } catch (error) {
      testInfo.skip(true, `Electron launch unavailable: ${error.message}`);
      return;
    }
    try {
      const window = await app.firstWindow();
      await expect(window.locator("#open-cli, text=Open an existing")).toHaveCount({ timeout: 15000 }).catch(() => {});
      const openCli = window.locator("#open-cli");
      await window.getByText("More setup options", { exact: true }).click();
      await expect(openCli).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
