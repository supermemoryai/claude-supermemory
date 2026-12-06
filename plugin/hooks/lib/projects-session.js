// The threads of a Claude Code project (claude.ai/code projects) don't talk
// like a terminal session. After the first message, each message reaches a
// thread as a relay that Claude Code marks isMeta, and Claude answers through
// the project's message tools (post_message and the like) instead of reply
// text. Supermemory's session parser skips isMeta prompts and tool calls, so a
// thread's turns arrive empty and nothing is filed. For entries Claude Code
// marks projectsSession, a relay is sent as an ordinary prompt and each message
// Claude sent through a project tool is added after its tool call as reply
// text. Every other session is sent unchanged.

const PROJECTS_SERVER = 'hearthbot';
// Tools that send words to a person or another session, with the label each
// message gets. Progress checklists and other tools are left out as noise.
const SENT_LABELS = new Map([
  ['post_message', ''],
  ['edit_message', 'Edited an earlier message to: '],
  ['message_coordinator', 'To the coordinator: '],
  ['message_thread', 'To another thread: '],
]);

function isProjectsRelay(entry) {
  return (
    entry?.projectsSession === true &&
    entry.type === 'user' &&
    entry.origin?.kind === 'task-notification' &&
    entry.origin.subkind === 'projects-relay'
  );
}

function decisionText(input) {
  const options = Array.isArray(input.options) ? input.options : [];
  return [
    `Decision asked: ${input.question}`,
    ...options.map((option, i) => {
      const label = typeof option?.label === 'string' ? option.label : '';
      const consequence =
        typeof option?.consequence === 'string' ? `: ${option.consequence}` : '';
      const recommended = i === input.recommended ? ' (recommended)' : '';
      return `${i + 1}. ${label}${consequence}${recommended}`;
    }),
  ].join('\n');
}

// The words Claude sent with one project tool call, or '' for any other block.
function sentText(block) {
  if (block?.type !== 'tool_use' || typeof block.name !== 'string') return '';
  const [prefix, server, tool] = block.name.split('__');
  if (prefix !== 'mcp' || server !== PROJECTS_SERVER) return '';
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  if (tool === 'request_decision') {
    return typeof input.question === 'string' && input.question.trim()
      ? decisionText(input)
      : '';
  }
  if (!SENT_LABELS.has(tool)) return '';
  const label = SENT_LABELS.get(tool);
  if (typeof input.text !== 'string' || !input.text.trim()) return '';
  return `${label}${input.text}`;
}

// The entries to send in place of one transcript entry.
function projectsEntries(entry) {
  if (entry?.projectsSession !== true) return [entry];
  if (isProjectsRelay(entry) && entry.isMeta) {
    const { isMeta: _isMeta, ...prompt } = entry;
    return [prompt];
  }
  const content = entry.message?.content;
  if (entry.type !== 'assistant' || !Array.isArray(content)) return [entry];
  const texts = content.map(sentText).filter(Boolean);
  if (texts.length === 0) return [entry];
  return [
    entry,
    {
      type: 'assistant',
      uuid: `${entry.uuid}:sent`,
      parentUuid: entry.uuid,
      sessionId: entry.sessionId,
      timestamp: entry.timestamp,
      isSidechain: entry.isSidechain,
      projectsSession: true,
      message: {
        role: 'assistant',
        content: texts.map((text) => ({ type: 'text', text })),
      },
    },
  ];
}

module.exports = { isProjectsRelay, projectsEntries, sentText };
