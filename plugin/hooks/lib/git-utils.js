const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function findGitRoot(cwd) {
  const isolateWorktrees = process.env.SUPERMEMORY_ISOLATE_WORKTREES === 'true';

  try {
    if (isolateWorktrees) {
      const gitRoot = execSync('git rev-parse --show-toplevel', {
        cwd,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      return gitRoot || null;
    }

    const gitCommonDir = execSync('git rev-parse --git-common-dir', {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

    if (gitCommonDir === '.git') {
      const gitRoot = execSync('git rev-parse --show-toplevel', {
        cwd,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      return gitRoot || null;
    }

    const resolved = path.resolve(cwd, gitCommonDir);

    if (
      path.basename(resolved) === '.git' &&
      !resolved.includes(`${path.sep}.git${path.sep}`)
    ) {
      return path.dirname(resolved);
    }

    const gitRoot = execSync('git rev-parse --show-toplevel', {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return gitRoot || null;
  } catch {
    return null;
  }
}

// Cloud sessions and Claude Code project threads start in a workspace folder
// that holds the cloned repositories, not inside one. That folder has the same
// path on every cloud VM, so a path-based identity would put every cloud
// session in one container. When it holds exactly one repository, use that.
function findWorkspaceRepo(cwd) {
  if (process.env.CLAUDE_CODE_REMOTE !== 'true') return null;
  try {
    const repos = fs
      .readdirSync(cwd, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          fs.existsSync(path.join(cwd, entry.name, '.git')),
      );
    return repos.length === 1 ? path.join(cwd, repos[0].name) : null;
  } catch {
    return null;
  }
}

function getGitRoot(cwd) {
  const root = findGitRoot(cwd);
  if (root) return root;
  const repo = findWorkspaceRepo(cwd);
  return repo ? findGitRoot(repo) : null;
}

module.exports = { getGitRoot };
