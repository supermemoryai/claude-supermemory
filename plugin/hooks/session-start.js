const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getProfile } = require('./lib/api');
const { getNamespace, getProjectName } = require('./lib/container-tag');
const { loadProjectConfig } = require('./lib/project-config');
const {
  loadSettings,
  getAuthToken,
  getBaseUrl,
  getMcpUrl,
  getApiVersion,
  getPersonalNamespace,
  debugLog,
} = require('./lib/settings');
const { BRAND, MARK, bold, gray } = require('./lib/colors');
const { readStdin, writeOutput } = require('./lib/stdin');
const { startBackgroundAuth, getOAuthConfig } = require('./lib/auth');
const { getUserFriendlyError } = require('./lib/error-helpers');
const { LAST_SESSION_FILE } = require('./lib/last-session');
const { getSkipReason } = require('./lib/session-scope');
const {
  pruneState,
  readCaptureNotice,
  writeState,
} = require('./lib/session-state');

const STATUSLINE_INSTALLED_FILE = path.join(
  os.homedir(),
  '.supermemory-claude',
  'statusline-installed',
);
// Only the old install marker plus the exact entry it wrote proves ownership.
function removeLegacyStatusline() {
  if (!fs.existsSync(STATUSLINE_INSTALLED_FILE)) return null;
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
  try {
    const stat = fs.lstatSync(settingsPath);
    if (!stat.isFile()) return null;
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const entry = settings?.statusLine;
    if (
      entry &&
      !Array.isArray(entry) &&
      Object.keys(entry).length === 3 &&
      entry.type === 'command' &&
      entry.command === 'node ~/.supermemory-claude/statusline-current' &&
      entry.refreshInterval === 1
    ) {
      delete settings.statusLine;
      const tmp = path.join(
        path.dirname(settingsPath),
        `.settings.supermemory-${crypto.randomUUID()}.tmp`,
      );
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, {
          flag: 'wx',
          mode: stat.mode & 0o777,
        });
        fs.renameSync(tmp, settingsPath);
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch {}
      }
    }
    fs.unlinkSync(STATUSLINE_INSTALLED_FILE);
    return null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return `${MARK} could not finish removing the old Supermemory status line: ${err.message}`;
  }
}

const MARK_TIP_FILE = path.join(
  os.homedir(),
  '.supermemory-claude',
  'mark-tip-shown',
);

function markTip() {
  try {
    if (fs.existsSync(MARK_TIP_FILE)) return null;
    fs.mkdirSync(path.dirname(MARK_TIP_FILE), { recursive: true });
    fs.writeFileSync(MARK_TIP_FILE, new Date().toISOString());
    return `${MARK} is the supermemory mark — whenever you see it (notices or Claude's answers), that information came from supermemory.`;
  } catch {
    return null;
  }
}

function welcomeBackNotice(namespace) {
  try {
    const last = JSON.parse(fs.readFileSync(LAST_SESSION_FILE, 'utf-8'));
    if (!last.savedAt || last.containerTag !== namespace) return null;
    const hours = (Date.now() - new Date(last.savedAt).getTime()) / 3600000;
    if (hours < 6) return null;
    const ago =
      hours < 48
        ? `${Math.round(hours)}h ago`
        : `${Math.round(hours / 24)}d ago`;
    return `welcome back — last session here ${ago}`;
  } catch {
    return null;
  }
}

function normalizeMemoryKey(text) {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function formatContext(
  profileResult,
  maxItems,
  namespace,
  projectName,
  personalProfileResult = null,
  personalNamespace = null,
) {
  const profileText = (items, limit = maxItems) =>
    (items || [])
      .map((item) => (typeof item === 'string' ? item : item?.memory))
      .filter((text) => typeof text === 'string' && text.trim())
      .slice(0, limit);
  const statics = profileText(profileResult?.profile?.static);
  const dynamics = profileText(profileResult?.profile?.dynamic);

  const seen = new Set(
    [...statics, ...dynamics].map((text) => normalizeMemoryKey(text)),
  );
  const personalItems = [];
  if (personalProfileResult) {
    const candidates = [
      ...profileText(personalProfileResult?.profile?.static, Infinity),
      ...profileText(personalProfileResult?.profile?.dynamic, Infinity),
    ];
    for (const item of candidates) {
      if (personalItems.length >= maxItems) break;
      const key = normalizeMemoryKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      personalItems.push(item);
    }
  }

  const loaded = statics.length + dynamics.length + personalItems.length;
  if (loaded === 0) return { context: null, loaded: 0 };

  const sections = [];
  if (statics.length > 0) {
    sections.push(
      `## User Profile (Persistent)\n${statics.map((f) => `- ◪ ${f}`).join('\n')}`,
    );
  }
  if (dynamics.length > 0) {
    sections.push(
      `## Recent Context\n${dynamics.map((f) => `- ◪ ${f}`).join('\n')}`,
    );
  }
  if (personalItems.length > 0) {
    sections.push(
      `## Personal Profile (Cross-Repo)\n${personalItems.map((f) => `- ◪ ${f}`).join('\n')}`,
    );
  }

  const containerLines = [`This project's memory container: ${namespace}`];
  if (personalNamespace && personalItems.length > 0) {
    containerLines.push(`Personal memory container: ${personalNamespace}`);
  }

  return {
    loaded,
    context: `<supermemory-context>
Recalled memory for this project (${projectName}). Every line marked ◪ comes from supermemory — when citing one, keep the mark and phrase it naturally (e.g. "◪ last week you told me about X"). If you name the source, say "from supermemory" — never "from memory".
${containerLines.join('\n')}

${sections.join('\n\n')}
</supermemory-context>`,
  };
}

// Stop is async and exits 0, so a failed save only reaches the user here.
function captureFailureNotice() {
  const message = readCaptureNotice()?.message;
  if (!message) return null;
  return {
    systemMessage: `${MARK} session save failed — ${message}`,
    status: `Session save failed: ${message}`,
  };
}

function output(additionalContext, systemMessageParts) {
  const systemMessage = systemMessageParts.filter(Boolean).join('\n');
  writeOutput({
    ...(systemMessage ? { systemMessage } : {}),
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext,
    },
  });
}

async function main() {
  const settings = loadSettings();
  let sessionId;

  try {
    const input = await readStdin();
    const skipReason = getSkipReason(input, settings);
    if (skipReason) {
      debugLog(settings, 'Supermemory skipped', { reason: skipReason });
      writeOutput({ continue: true, suppressOutput: true });
      return;
    }
    sessionId = input.session_id;
    const cwd = input.cwd || process.cwd();

    const statuslineCleanupNotice = removeLegacyStatusline();
    pruneState();
    writeState(sessionId, 'context', {
      status: 'loading',
      memoryItemsLoaded: 0,
    });

    const projectConfig = loadProjectConfig(cwd);
    const projectName = getProjectName(cwd);
    const namespace = getNamespace(cwd);

    debugLog(settings, 'SessionStart', { cwd, projectName, namespace });

    const authStartedAt = Date.now();
    let apiKey;
    try {
      apiKey = await getAuthToken(cwd, projectConfig);
    } catch (error) {
      if (error.code !== 'AUTH_REQUIRED') throw error;
      try {
        apiKey = await startBackgroundAuth(
          getOAuthConfig(
            getBaseUrl(cwd, projectConfig),
            getMcpUrl(cwd, projectConfig),
          ),
          Math.max(1, 20000 - (Date.now() - authStartedAt)),
        );
      } catch (authErr) {
        writeState(sessionId, 'context', {
          status: 'error',
          memoryItemsLoaded: 0,
        });
        output(
          `<supermemory-status>
${authErr.message === 'AUTH_PENDING' ? 'Finish connecting Supermemory in the browser window (you have 5 minutes). Memory turns on from your next message.' : 'Authentication failed. Start a new session to retry login.'}
If the browser did not open, run: node "${path.join(__dirname, 'lib/auth.js')}" login
Or set the SUPERMEMORY_CC_API_KEY environment variable.
</supermemory-status>`,
          [captureFailureNotice()?.systemMessage],
        );
        return;
      }
    }

    const baseUrl = getBaseUrl(cwd, projectConfig);
    const apiVersion = getApiVersion(cwd, projectConfig);
    const personalNamespace = getPersonalNamespace(
      cwd,
      projectConfig,
      namespace,
    );

    let profileResult = null;
    let personalProfileResult = null;
    let apiError = null;
    const [repoOutcome, personalOutcome] = await Promise.allSettled([
      getProfile(baseUrl, apiKey, namespace, projectName, { apiVersion }),
      personalNamespace
        ? getProfile(baseUrl, apiKey, personalNamespace, projectName, {
            apiVersion,
          })
        : Promise.resolve(null),
    ]);
    if (repoOutcome.status === 'fulfilled') {
      profileResult = repoOutcome.value;
    } else {
      const err = repoOutcome.reason;
      if ((err?.status ?? err?.statusCode) !== 404)
        apiError = getUserFriendlyError(err);
      debugLog(settings, 'Profile fetch failed', {
        error: getUserFriendlyError(err),
      });
    }
    if (personalOutcome.status === 'fulfilled') {
      personalProfileResult = personalOutcome.value;
    } else {
      debugLog(settings, 'Personal profile fetch failed', {
        personalNamespace,
        error: getUserFriendlyError(personalOutcome.reason),
      });
    }

    const { context, loaded } = formatContext(
      profileResult,
      settings.maxProfileItems,
      namespace,
      projectName,
      personalProfileResult,
      personalNamespace,
    );

    writeState(sessionId, 'context', {
      status: apiError ? 'error' : 'ready',
      memoryItemsLoaded: loaded,
    });

    const memoryNotice =
      loaded > 0
        ? `${BRAND} ${gray('·')} ${loaded} ${loaded === 1 ? 'memory' : 'memories'} loaded for ${bold(projectName)}`
        : null;

    const captureNotice = captureFailureNotice();
    output(
      (apiError
        ? `<supermemory-status>\n${apiError}\n</supermemory-status>\n`
        : '') +
        (captureNotice
          ? `<supermemory-status>\n${captureNotice.status}\n</supermemory-status>\n`
          : '') +
        (context ||
          (apiError
            ? `<supermemory-context>
Memory could not be loaded this session — do not assume this project has no memories.
</supermemory-context>`
            : `<supermemory-context>
No previous memories found for this project (container: ${namespace}).
Memories will be saved as you work.
</supermemory-context>`)),
      [
        captureNotice?.systemMessage,
        [memoryNotice, welcomeBackNotice(namespace)]
          .filter(Boolean)
          .join(gray(' · ')) || null,
        markTip(),
        statuslineCleanupNotice,
      ],
    );
  } catch (err) {
    const friendly = getUserFriendlyError(err);
    console.error(`Supermemory: ${friendly}`);
    writeState(sessionId, 'context', { status: 'error', memoryItemsLoaded: 0 });
    output(
      `<supermemory-status>
Failed to load memories: ${friendly}
Session will continue without memory context.
</supermemory-status>`,
      [captureFailureNotice()?.systemMessage],
    );
  }
}

main().catch((err) => {
  console.error(`Supermemory fatal: ${err.message}`);
  process.exit(1);
});
