const fs = require('node:fs');
const path = require('node:path');
const { getGitRoot } = require('./git-utils');

const CONFIG_DIR = path.join('.claude', '.supermemory-claude');
const CONFIG_FILE = 'config.json';

function getConfigPath(cwd) {
  const gitRoot = getGitRoot(cwd);
  const basePath = gitRoot || cwd;
  return path.join(basePath, CONFIG_DIR, CONFIG_FILE);
}

// Every session of a Claude Code project (its project chat and its threads)
// shares one project files folder. A session there with no repository, such
// as the project chat, reads the project's setting from that folder, so it
// saves to the same container as the project's threads instead of a shared
// per-path one.
function getProjectFilesConfigPath(cwd) {
  if (process.env.CLAUDE_CODE_REMOTE !== 'true') return null;
  if (process.env.CLAUDE_CODE_PROJECTS_SESSION !== '1') return null;
  if (getGitRoot(cwd)) return null;
  const dir = process.env.SUPERMEMORY_PROJECT_FILES_DIR || '/mnt/project-files';
  return path.join(dir, '.supermemory-claude', CONFIG_FILE);
}

function readConfig(configPath) {
  try {
    if (configPath && fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch {}
  return null;
}

function loadProjectConfig(cwd) {
  return (
    readConfig(getConfigPath(cwd)) ||
    readConfig(getProjectFilesConfigPath(cwd))
  );
}

function saveProjectConfig(cwd, config) {
  const gitRoot = getGitRoot(cwd);
  const basePath = gitRoot || cwd;
  const dirPath = path.join(basePath, CONFIG_DIR);
  const configPath = path.join(dirPath, CONFIG_FILE);

  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }

  const existing = loadProjectConfig(cwd) || {};
  const data = {
    ...existing,
    ...config,
  };
  fs.writeFileSync(configPath, JSON.stringify(data, null, 2));
  return configPath;
}

module.exports = {
  getConfigPath,
  getProjectFilesConfigPath,
  loadProjectConfig,
  saveProjectConfig,
};
