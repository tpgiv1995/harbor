'use strict';

const YOLO_CWD = 'C:\\dev';

function composeTaskPrompt({ task, listName, extraInstructions = '', yolo = false }) {
  const lines = [
    'Assigned Harbor task:',
    `Title: ${task.title}`,
    `Task ID: ${task.id}`,
    `List: ${listName || 'Unknown'}`,
    `Due date: ${task.dueDate || 'None'}`,
    `Tags: ${(task.tags || []).join(', ') || 'None'}`,
    'Note:',
    task.notes || '(none)',
  ];
  if (extraInstructions) lines.push('', 'Additional instructions:', String(extraInstructions));
  if (yolo) lines.push('', 'First locate the correct project yourself before doing any work. Do not assume the launch folder is the project.');
  lines.push(
    '',
    'Implement this task fully and verify the result in production terms.',
    `Once you verify the work, mark this task complete with harbor-tasks done ${task.id}`,
    'Address the task by the exact task ID above, never by its title.',
    'Do not add, complete, or modify any other Harbor task.',
  );
  return lines.join('\n');
}

// Claude mints an id at launch. Other programs name their conversation later.
// Listen first: a fast first message can reach the renderer before the IPC reply.
async function launchAssignment(api, request) {
  if (request.provider === 'claude') return (await api.newInProject(request))?.sessionId;
  const early = new Map();
  let pane, timer, resolveLink;
  const linked = new Promise(resolve => { resolveLink = resolve; });
  const off = api.onLaunched(event => {
    if (!event.paneId || event.provider !== request.provider || !event.sessionId || /^(pane|live):/.test(event.sessionId)) return;
    if (!pane) early.set(event.paneId, event.sessionId);
    else if (pane === event.paneId) resolveLink(event.sessionId);
  });
  try {
    const result = await api.newInProject(request);
    if (result?.sessionId) return result.sessionId;
    pane = result?.paneId;
    if (!pane) return null;
    if (early.has(pane)) return early.get(pane);
    // Same deadline as revealNewSessionWindow's transcript lookup.
    timer = setTimeout(() => resolveLink(null), 10 * 60_000);
    return await linked;
  } finally { clearTimeout(timer); off(); }
}

module.exports = { YOLO_CWD, composeTaskPrompt, launchAssignment };
