# Screen control

In a live Harbor chat on Windows, choose **+** beside the message box, then **Use screen**. Select one open window and tell the current agent what to do.

* **In background** uses Windows accessibility controls. Your pointer and the front window stay where you left them. You can use your mouse. Typing stops the task. If the window exposes no controls, try Watch.
* **Watch** brings that app forward. A strip names the agent and has a **Stop** button. Clicking, moving the pointer, typing, or pressing Esc stops the task.
* **F9** records one task for the most recent eligible window. Pause or press F9 again to review your words. Watch starts after five seconds. Press Esc to cancel. To pause the countdown, click in the dialog or start editing. Check the window, task, and mode, then choose Start. Remote apps always need a button press. This uses the same microphone and transcription service as dictation.
* If a session asks, choose **Review**, check the window and task, and choose **Allow and watch** or **Allow in background**. To refuse, choose **Decline** on the request.

Access ends after one task or five minutes, whichever comes first. Stop also ends a background task. A stopped action might already have completed, so check the window before starting again. Keep passwords, payments, deleting, and sending in your own hands.

## Setup

Requires Windows 11 x64, Node.js, the sources for this version, and an existing MCP portal shared by the agent programs.
Its JSON registry needs a `servers` object and its `invoke` tool must forward image blocks. The portal client exposes request, observe, act, and finish. Only the local Harbor window grants access.

1. Use [DeskDive 0.5.2](https://github.com/lymvista/DeskDive/releases/tag/v0.5.2), the Windows x64 archive named `deskdive-x86_64-pc-windows-msvc.zip`. Keep it zipped. The portable Windows executable is unsigned.
2. Locate [agent-desktop 1.4.1](https://github.com/vercel-labs/agent-desktop/releases/tag/v1.4.1) for Windows x64. Use the executable from your existing background desktop tool if it has this version.
3. From a Harbor source checkout run the following with your own file locations.

```powershell
node setup\screen\install.cjs --archive C:\Apps\deskdive-x86_64-pc-windows-msvc.zip --appdesk C:\Apps\agent-desktop\agent-desktop.exe --registry C:\Apps\portal\registry.json
```

The installer verifies both releases, compiles the window guard, and registers one client named `screen`. It saves a backup beside the registry before changing it. The default registry is `%USERPROFILE%\.mcp-portal\registry.json`. Restart Harbor and open a new agent session. If the portal caches tool lists, refresh its screen catalog.

The installer uses no account, installer service, or updater. DeskDive runs only during watched jobs, in headless MCP mode with standard local review. It receives no model keys. Harbor verifies both executable versions before use and reads settings from `%USERPROFILE%\.harbor\screen.json`. Set up again after changing versions. The current agent can see window content, including pictures for watched tasks.

For web pages, use the browser tools. Switch to file or app-specific tools when possible. Minimized windows, browsers, shells, sign-in dialogs, and remote desktops are excluded. To enable a specific published Citrix app, supply its exact title with `--remote=` during setup. Add exclusions with `--exclude=` followed by a name or title fragment. Exclusions take priority. Approved remote apps require Watch, an unchanged picture, and a readable navigation label. Remote typing is unavailable. Windows text recognition runs locally and can misread text.

To disconnect, close Harbor, remove its `screen` entry from the portal registry, and move `screen.json` out of the settings folder. Restart Harbor.
