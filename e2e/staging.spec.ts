// Staging smoke test: a new account, a real GitHub connection, rules set on the Permissions page,
// real MCP tool calls over OAuth, an approval, the Logs page, then cleanup. See e2e/README.md.
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { requiredSettings } from "./env.js";
import { answerIfAsked, connectMcpClient, finishGitHubAuthorize, githubApi, MCP_CLIENT_NAME } from "./helpers.js";

const READ_TOOL = "github_list_repos";
const WRITE_TOOL = "github_create_issue";
// Staging holds an Ask call for up to APPROVAL_HOLD_MS (45 s by default, 55 s at most).
const HELD_CALL_TIMEOUT_MS = 90_000;

type Structured = Record<string, unknown>;

test("staging smoke: sign-up, GitHub, rules, MCP calls, approval, logs", async ({ page, baseURL }) => {
  const env = requiredSettings();
  const github = githubApi(env.githubToken, env.githubRepo);
  const runId = `${Date.now()}-${randomBytes(3).toString("hex")}`;
  const issueTitle = `Gatepoint e2e smoke ${runId}`;
  let client: Client | undefined;
  let issueNumber: number | undefined;
  let connected = false;
  let passed = false;

  try {
    await test.step("sign up a new account", async () => {
      await page.goto("/dashboard");
      await page.getByRole("button", { name: "Create tenant" }).click();
      await page.locator("#tenantName").fill(`E2E ${runId}`);
      await page.locator("#ownerName").fill("Gatepoint E2E");
      await page.locator("#signupEmail").fill(`gatepoint-e2e-${runId}@example.com`);
      // A throwaway password for a throwaway account; never printed.
      await page.locator("#signupPassword").fill(randomBytes(18).toString("base64url"));
      await page.getByRole("button", { name: "Create workspace" }).click();
      await expect(page).not.toHaveURL(/\/dashboard/);
    });

    await test.step("connect GitHub through the GitHub App", async () => {
      await page.goto("/connections");
      await page.getByRole("link", { name: "Connect a GitHub account" }).click();
      await finishGitHubAuthorize(page, baseURL!);
      await expect(page.getByRole("group", { name: "Connect error" })).toHaveCount(0);
      connected = true;
      await page.goto("/connections/github");
      await expect(page.getByRole("list", { name: "Connected GitHub accounts" })).toBeVisible();
    });

    await test.step("connect an MCP client over OAuth", async () => {
      client = await connectMcpClient(page, baseURL!);
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toContain(READ_TOOL);
      expect(names).toContain(WRITE_TOOL);
    });

    await test.step("set the agent's rules: List repositories Allow, Open an issue Ask", async () => {
      await setAgentRules(page);
    });

    await test.step("the allowed read returns data", async () => {
      const result = await client!.callTool({ name: READ_TOOL, arguments: { perPage: 100 } });
      expect(result.isError ?? false).toBe(false);
      const repos = (result.structuredContent as { repos: Array<{ repo: string }> }).repos.map((r) => r.repo);
      expect(repos.map((repo) => repo.toLowerCase())).toContain(env.githubRepo.toLowerCase());
    });

    let approvalId = "";
    await test.step("the Ask write returns approval_pending and has not run", async () => {
      const result = await client!.callTool(
        {
          name: WRITE_TOOL,
          arguments: { repo: env.githubRepo, title: issueTitle, body: "Opened by Gatepoint's e2e smoke test." },
        },
        undefined,
        { timeout: HELD_CALL_TIMEOUT_MS },
      );
      const structured = result.structuredContent as Structured;
      expect(structured.status).toBe("approval_pending");
      approvalId = String(structured.approval_id);
      expect(approvalId).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(await github.issuesTitled(issueTitle)).toHaveLength(0);
    });

    await test.step("approve it in the dashboard; it runs exactly once", async () => {
      await page.goto(`/approvals/${approvalId}`);
      await page.getByRole("button", { name: /^Approve once:/ }).click();
      await expect(page.getByRole("button", { name: /^Approve once:/ })).toHaveCount(0);

      // The first answer can be approved_running while the gateway is still running it.
      let outcome: Structured = {};
      for (let attempt = 0; attempt < 3 && typeof outcome.number !== "number"; attempt++) {
        const result = await client!.callTool(
          { name: "gatepoint_await_approval", arguments: { approval_id: approvalId } },
          undefined,
          { timeout: HELD_CALL_TIMEOUT_MS },
        );
        outcome = (result.structuredContent ?? {}) as Structured;
        expect(result.isError ?? false).toBe(false);
      }
      expect(outcome.repo).toBe(env.githubRepo);
      issueNumber = outcome.number as number;
      expect(typeof issueNumber).toBe("number");

      // Asking again returns the same outcome and runs nothing more.
      const again = await client!.callTool(
        { name: "gatepoint_await_approval", arguments: { approval_id: approvalId } },
        undefined,
        { timeout: HELD_CALL_TIMEOUT_MS },
      );
      expect((again.structuredContent as Structured).number).toBe(issueNumber);

      const issues = await github.issuesTitled(issueTitle);
      expect(issues.map((issue) => issue.number)).toEqual([issueNumber]);
    });

    await test.step("Logs show both calls and their decisions", async () => {
      await page.goto("/logs");
      const row = (title: string) =>
        page
          .getByRole("row")
          .filter({ has: page.getByRole("button", { name: new RegExp(`^View details: ${title} at`) }) });
      await expect(async () => {
        await page.reload();
        await expect(row("List repositories").filter({ hasText: "Allowed" }).first()).toBeVisible({ timeout: 5_000 });
        await expect(row("Open an issue").filter({ hasText: "Asked → approved" }).first()).toBeVisible({
          timeout: 5_000,
        });
      }).toPass({ timeout: 60_000 });
    });
    passed = true;
  } finally {
    await test.step("clean up", async () => {
      const problems: string[] = [];
      const attempt = async (what: string, run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (error) {
          problems.push(`${what}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
        }
      };
      if (client) await attempt("close the MCP client", () => client!.close());
      // Also closes an issue a failed run created before it could read the number.
      await attempt("close the test issue", async () => {
        const numbers = new Set((await github.issuesTitled(issueTitle)).map((issue) => issue.number));
        if (issueNumber !== undefined) numbers.add(issueNumber);
        for (const number of numbers) await github.closeIssue(number);
      });
      if (connected) await attempt("disconnect GitHub", () => disconnectGitHub(page));
      // The account and its workspace stay: Gatepoint has no way to delete them yet.
      if (!problems.length) return;
      const message = `Cleanup left something behind:\n- ${problems.join("\n- ")}`;
      // After a failed step its error stays the one reported; the leftovers are only logged.
      if (passed) throw new Error(message);
      console.warn(message);
    });
  }
});

/**
 * Gives the agent the OAuth sign-in created rules of its own for two GitHub actions. Each action is
 * turned off and on again, so the panel saves a rule for the agent even where it matches the
 * workspace default (reading is allowed and writing asks, out of the box).
 */
async function setAgentRules(page: Page): Promise<void> {
  await page.goto("/permissions");
  const agentSelect = page.getByRole("combobox", { name: "Agent", exact: true });
  const labels = await agentSelect.locator("option").allTextContents();
  const agentName = labels.find((label) => label.includes(MCP_CLIENT_NAME));
  expect(agentName, `an agent named after "${MCP_CLIENT_NAME}" in ${JSON.stringify(labels)}`).toBeTruthy();
  await agentSelect.selectOption({ label: agentName! });
  await expect(page.getByTestId("scope-note")).toContainText(`Changes save for ${agentName} only.`);

  const panel = await openGitHubPanel(page);
  const read = panel.locator('[data-action="github.list_repos"]');
  const write = panel.locator('[data-action="github.create_issue"]');
  for (const row of [read, write]) {
    await row.getByRole("checkbox").uncheck();
    await row.getByRole("checkbox").check();
  }
  await setSwitch(page, read.getByRole("switch"), false);
  await setSwitch(page, write.getByRole("switch"), true);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await answerIfAsked(page, "Save these changes?", "Save");
  await expect(page.getByTestId("save-state")).toHaveText("All changes saved.");

  // Read back from the gateway: the hash keeps the agent selected across the reload.
  await page.reload();
  const saved = await openGitHubPanel(page);
  await expect(saved.locator('[data-action="github.list_repos"]')).toContainText(`On · set for ${agentName}`);
  await expect(saved.locator('[data-action="github.create_issue"]')).toContainText(
    `On, asks first · set for ${agentName}`,
  );
  await saved.getByRole("button", { name: "Close", exact: true }).click();
}

async function openGitHubPanel(page: Page) {
  await page.getByRole("button", { name: "Open GitHub details" }).click();
  const panel = page.getByRole("dialog", { name: "GitHub" });
  await expect(panel).toBeVisible();
  return panel;
}

async function setSwitch(page: Page, control: ReturnType<Page["getByRole"]>, on: boolean): Promise<void> {
  if ((await control.getAttribute("aria-checked")) !== String(on)) {
    await control.click();
    await answerIfAsked(page, "Confirm this change", "Yes, change it");
  }
  await expect(control).toHaveAttribute("aria-checked", String(on));
}

async function disconnectGitHub(page: Page): Promise<void> {
  await page.goto("/connections/github");
  await page.getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  const dialog = page.getByRole("dialog", { name: /^Disconnect / });
  await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(dialog).toBeHidden();
}
