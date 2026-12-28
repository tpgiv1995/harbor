'use strict';

function localTime(at) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function quick(now = Date.now()) {
  const today = new Date(now);
  const ten = today.setHours(22, 0, 0, 0);
  today.setDate(today.getDate() + 1);
  return [
    { label: 'In 1 hour', at: now + 3600000 },
    { label: 'Tonight 10 PM', at: ten },
    { label: 'Tomorrow 8 AM', at: today.setHours(8, 0, 0, 0) },
  ].filter((choice) => choice.at > now);
}
function resets(data, now = Date.now()) {
  const labels = { fiveHour: 'Five-hour reset', weekly: 'Weekly reset', monthly: 'Monthly reset' };
  const times = data?.windows?.map((window) => [labels[window.kind] || 'Plan reset', window.resetsAt])
    || [['Five-hour reset', data?.fiveHourResetsAt], ['Weekly reset', data?.weeklyResetsAt]];
  return times
    .filter(([, seconds]) => Number.isFinite(seconds) && seconds * 1000 > now)
    .map(([label, seconds]) => ({ label, at: seconds * 1000 + 60000 }));
}
function dateLabel(at) {
  return new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function visible(items, sessionId) {
  return items.filter((item) => item.sessionId === sessionId || item.state === 'ask');
}
function restored(draft, item) {
  return { text: [draft.text, item.text].filter(Boolean).join('\n\n'), attachments: [...(draft.attachments || []), ...item.attachments] };
}
function focusMessage(field) {
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  field.scrollTop = field.scrollHeight;
}
module.exports = { focusMessage, quick, localTime, resets, dateLabel, visible, restored };
