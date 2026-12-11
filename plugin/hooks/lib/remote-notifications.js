// Cloud sessions (Claude Code on the web, and the threads of Claude Code
// projects) don't receive a scheduled task, or a message queued for the
// session, as a prompt. The prompt is a <task-notification> asking Claude to
// call ReadNotifications, which session-scope.js hides as a host notification,
// and the stored text comes back in that tool's result, which Supermemory's
// session parser skips, so the turn is never saved. After each ReadNotifications
// result, the notifications it read are added as one prompt. Transcripts
// without that tool are unchanged.
const { cleanContent } = require('./transcript');

const ORIGIN_LABELS = new Map([['trigger_fire', 'Scheduled task']]);

function notificationText(notification) {
  const text = cleanContent(notification?.content);
  if (!text) return '';
  const origin =
    typeof notification.origin === 'string' ? notification.origin : '';
  const label =
    ORIGIN_LABELS.get(origin) ||
    (origin ? `Notification (${origin})` : 'Notification');
  return `${label}: ${text}`;
}

function isToolResult(entry) {
  const content = entry.message?.content;
  return (
    Array.isArray(content) &&
    content.some((block) => block?.type === 'tool_result')
  );
}

// The entries to send in place of one transcript entry.
function notificationEntries(entry) {
  const read = entry?.toolUseResult?.notifications;
  if (entry?.type !== 'user' || !Array.isArray(read) || !isToolResult(entry)) {
    return [entry];
  }
  const texts = read.map(notificationText).filter(Boolean);
  if (texts.length === 0) return [entry];
  return [
    entry,
    {
      type: 'user',
      uuid: `${entry.uuid}:notifications`,
      parentUuid: entry.uuid,
      sessionId: entry.sessionId,
      timestamp: entry.timestamp,
      isSidechain: entry.isSidechain,
      message: { role: 'user', content: texts.join('\n\n') },
    },
  ];
}

module.exports = { notificationEntries, notificationText };
