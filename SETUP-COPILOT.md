# Microsoft 365 Copilot setup (optional)

The workspace can use **Microsoft 365 Copilot** instead of the slower model on the laptop (Ollama) for:
suggested details in **Add email** and **New application from a document**, **document summaries**, and
**briefs / conversation prep**. You choose which one to use on **AI settings** (sidebar → Administration).

Copilot is **off until it's set up**. Setting it up needs **Ivey IT** (part A, once) and **Lauren** (part B, on her laptop).

> **What changes when Copilot is used:** the text the AI reads (a pasted email, the text of a document,
> or the records chosen for a brief) is **sent to Microsoft**, within Ivey's Microsoft 365 account, under
> Lauren's own sign-in. With the local model, nothing leaves the laptop. Check with Western's privacy
> office before using Copilot with real partner information.

---

## Part A: for Ivey IT (about 15 minutes)

The app uses Microsoft's **Copilot Chat API** (Microsoft Graph, `beta`, labelled *preview*):
<https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/ai-services/chat/overview>

**Requirements (from Microsoft's documentation):**
- Lauren has a **Microsoft 365 Copilot licence** (plus E3/E5 or equivalent). Users without one aren't supported.
- Delegated (signed-in user) access only; Microsoft doesn't support app-only access for this API.
- Microsoft says all seven of these **delegated** Graph permissions are required to call the Chat API:
  `Sites.Read.All`, `Mail.Read`, `People.Read.All`, `OnlineMeetingTranscript.Read.All`, `Chat.Read`,
  `ChannelMessage.Read.All`, `ExternalItem.Read.All`.
  The app itself never reads mail, files or chats directly. It only calls `POST /beta/copilot/conversations`
  and `POST /beta/copilot/conversations/{id}/chat`, with web grounding turned off.

**Steps (Microsoft Entra admin center → App registrations → New registration):**
1. Name: e.g. *EL Relationship Workspace (Copilot)*. Supported account types: **this organizational directory only**.
   No redirect URI is needed.
2. **Authentication** → *Advanced settings* → **Allow public client flows: Yes**. The app signs in with the
   OAuth **device code flow**. It is a public client: **no client secret or certificate**.
3. **API permissions** → Microsoft Graph → *Delegated* → add the seven permissions above, plus `openid`,
   `profile`, `offline_access` → **Grant admin consent**.
4. Optional: in *Enterprise applications*, set **Assignment required = Yes** and assign only Lauren (and colleagues later).
5. Send Lauren two values from the app's *Overview* page:
   - **Directory (tenant) ID**, or the tenant's domain
   - **Application (client) ID**

**Security notes for IT:**
- The app runs only on Lauren's laptop (a local server on `localhost`; requests from other sites or computers are refused).
- Tokens are kept **in memory only**: never written to disk, never sent to the browser page. Restarting the app signs out.
- It only contacts `login.microsoftonline.com` and `graph.microsoft.com/beta/copilot`. These hosts are fixed in the code (`server/copilot.ts`).
- Each Copilot answer is checked before use (quotes must appear in the original text, and unsupported claims are removed). Nothing is saved without Lauren's confirmation.
- Because the API is a **preview**, Microsoft may change it. If it stops working, the app says so, and Lauren can switch back to the local model.

---

## Part B: for Lauren (on her laptop, about 5 minutes)

1. In the project folder (`EL AFP`), create a new text file named exactly **`.env.local`**.
   (In VS Code: right-click in the file list → *New File* → type `.env.local`.)
2. Paste these lines, using the two values from IT:
   ```
   COPILOT_TENANT_ID=paste-the-directory-tenant-id-here
   COPILOT_CLIENT_ID=paste-the-application-client-id-here
   ```
   Save the file. It's ignored by git, so it never goes to GitHub.
   Optional extra lines: `COPILOT_TIME_ZONE=America/Toronto` (the default), and `AI_PROVIDER=local` to start on the local model instead.
3. Restart the app: in the terminal running it, press **Ctrl + C**, then type `npm run dev` and press Enter.
4. Open the app → **AI settings** → **Sign in with Microsoft**. A code appears. Click the link, type the code,
   and sign in with your Ivey/Western account. The page updates by itself when you're done.
5. Under **Which AI to use**, make sure **Microsoft 365 Copilot (Ivey)** is selected.

Each time the app is restarted, sign in again (step 4). Ollama doesn't need to be running while you use Copilot.

**If something goes wrong**, the AI settings page shows a plain message, for example:
- *"Ivey IT needs to grant admin consent…"*: part A step 3 isn't finished.
- *"…turn on 'Allow public client flows'"*: part A step 2.
- *"Microsoft refused the request (403)…"*: usually a missing Copilot licence or permissions.
- *"Copilot didn't answer in the expected format"*: Copilot replied in ordinary text instead of the requested format. Try again, or switch to the local model.

---

## How it works (for developers)

- `server/copilot.ts`: `CopilotConnector` (device code sign-in, token refresh in memory, chat call, `extractJson`),
  and `buildCopilotMessage` (the same system prompt and `<email>`/`<document>`/`<source>`-delimited input the local
  model gets, plus the JSON schema written out, because Copilot has no structured-output mode).
- `server/localAi.ts`: holds the chosen provider (memory; the default is Copilot when configured, unless `AI_PROVIDER=local`).
  `callModel` routes to Copilot or Ollama, never both. The validators run on every answer either way.
  Routes: `GET/POST /local-ai/settings`, `POST /local-ai/copilot/sign-in | cancel | sign-out` (JSON only, loopback only).
- `src/pages/AiSettingsPage.tsx`: provider choice and sign-in. `src/components/aiStatus.tsx`: the wording that says,
  next to every AI button, whether text stays on the computer or goes to Microsoft.
- Verified 2026-12-01 against a simulated Microsoft service that follows the documented request and response
  formats (34 checks: sign-in, refresh, 401/403, web search off, only Microsoft hosts, injection and invented
  values removed, no fallback). **Not yet tested against a real Copilot account.** Expect small fixes the first
  time IT sets it up.
