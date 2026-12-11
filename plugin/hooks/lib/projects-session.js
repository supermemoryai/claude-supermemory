// The threads of a Claude Code project (claude.ai/code projects) don't talk
// like a terminal session. After the first message, each message reaches a
// thread as a relay that Claude Code marks isMeta, or, when it arrives while
// Claude is working, as a queued_command attachment; and Claude answers through
// the project's message tools (post_message and the like) instead of reply
// text. Supermemory's session parser skips isMeta prompts, attachments and tool
// calls, so a thread's turns arrive empty and nothing is filed. The thread's
// opening wake and the coordinator's brief come appended to the session context
// (project instructions and memory), one isMeta entry the parser skips whole.
// For entries Claude Code marks projectsSession, the opening and each relay are
// sent as ordinary prompts, the session context itself is not sent, and each
// message Claude sent through a project tool is added after its tool call as
// reply text. Every other session is sent unchanged.

const PROJECTS_SERVER = 'hearthbot';
// Tools that send words to a person or another session, with the label each
// message gets. Progress checklists and other tools are left out as noise.
const SENT_LABELS = new Map([
  ['post_message', ''],
  ['edit_message', 'Edited an earlier message to: '],
  ['message_coordinator', 'To the coordinator: '],
  ['message_thread', 'To another thread: '],
]);

const SESSION_CONTEXT_OPEN = /^\s*<session-context(?:\s+nonce="([^"]*)")?[^>]*>/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

function isSessionContext(entry) {
  return (
    entry?.projectsSession === true &&
    entry.type === 'user' &&
    entry.isMeta === true &&
    SESSION_CONTEXT_OPEN.test(textOf(entry.message?.content))
  );
}

// What follows the session context in its entry (the opening wake and the coordinator's brief), as a prompt; null when nothing does. The closing tag must carry the opening tag's nonce, so text inside the context cannot end it early.
function openingPrompt(entry) {
  if (!isSessionContext(entry)) return null;
  const text = textOf(entry.message.content);
  const nonce = SESSION_CONTEXT_OPEN.exec(text)[1];
  const close = nonce
    ? `</session-context nonce="${nonce}">`
    : '</session-context>';
  const end = text.lastIndexOf(close);
  if (end === -1) return null;
  const opening = text.slice(end + close.length).trim();
  if (!opening) return null;
  return {
    type: 'user',
    uuid: `${entry.uuid}:opening`,
    parentUuid: entry.uuid,
    sessionId: entry.sessionId,
    timestamp: entry.timestamp,
    isSidechain: entry.isSidechain,
    projectsSession: true,
    message: { role: 'user', content: opening },
  };
}

function isRelayOrigin(origin) {
  return (
    origin?.kind === 'task-notification' && origin.subkind === 'projects-relay'
  );
}

function isProjectsRelay(entry) {
  return (
    entry?.projectsSession === true &&
    entry.type === 'user' &&
    isRelayOrigin(entry.origin)
  );
}

// A relay queued while Claude was working, as the prompt it was; null for any other entry.
function queuedRelay(entry) {
  const queued = entry?.attachment;
  if (entry?.type !== 'attachment' || queued?.type !== 'queued_command') {
    return null;
  }
  if (!isRelayOrigin(queued.origin)) return null;
  const content = queued.prompt;
  const empty =
    typeof content === 'string' ? !content.trim() : !Array.isArray(content);
  if (empty) return null;
  return {
    type: 'user',
    uuid: entry.uuid,
    parentUuid: entry.parentUuid,
    sessionId: entry.sessionId,
    timestamp: entry.timestamp,
    isSidechain: entry.isSidechain,
    projectsSession: true,
    origin: queued.origin,
    message: { role: 'user', content },
  };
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
  if (isSessionContext(entry)) {
    const opening = openingPrompt(entry);
    return opening ? [opening] : [];
  }
  if (isProjectsRelay(entry) && entry.isMeta) {
    const { isMeta: _isMeta, ...prompt } = entry;
    return [prompt];
  }
  const queued = queuedRelay(entry);
  if (queued) return [queued];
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

module.exports = { isProjectsRelay, openingPrompt, projectsEntries, sentText };
