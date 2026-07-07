import { exec } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { window } from 'vscode';

const execAsync = promisify(exec);

export interface CommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
  isMerge: boolean;
}

export interface FileChange {
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  file: string;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  lastCommitDate: string;
  lastCommitMessage: string;
  lastCommitAuthor: string;
  commitCount?: number;
  remote: boolean;
}

export class GitService {
  private workspaceRoot: string | undefined;

  constructor() {
    this.workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
    if (!this.workspaceRoot) {
      window.showErrorMessage('No workspace folder open');
    }
  }

  private async git(args: string): Promise<string> {
    if (!this.workspaceRoot) {
      throw new Error('No workspace root');
    }
    const { stdout, stderr } = await execAsync(`git ${args}`, {
      cwd: this.workspaceRoot,
    });
    if (stderr) {
      throw new Error(stderr);
    }
    return stdout.trim();
  }

  async getBranchesWithInfo(): Promise<BranchInfo[]> {
    const current = await this.getCurrentBranch();
    const output = await this.git(
      `branch --all --format="%(refname:short)|%(authordate:short)|%(subject)|%(authorname)"`
    );
    const lines = output.split('\n').filter(Boolean);
    const result: BranchInfo[] = [];

    for (const line of lines) {
      const [name, date, ...msgParts] = line.split('|');
      if (name === 'origin/HEAD') continue;
      const message = msgParts.slice(0, -1).join('|');
      const author = msgParts[msgParts.length - 1];
      const remote = name.startsWith('origin/');

      result.push({
        name,
        current: !remote && name === current,
        lastCommitDate: date || '',
        lastCommitMessage: message || '',
        lastCommitAuthor: author || '',
        remote,
      });
    }

    result.sort((a, b) => {
      if (a.current) return -1;
      if (b.current) return 1;
      return b.lastCommitDate.localeCompare(a.lastCommitDate);
    });

    return result;
  }

  async searchBranches(query: string): Promise<BranchInfo[]> {
    const all = await this.getBranchesWithInfo();
    if (!query) return all;
    const lower = query.toLowerCase();
    return all.filter(b => b.name.toLowerCase().includes(lower));
  }

  async getBranches(): Promise<string[]> {
    const output = await this.git('branch --all --format="%(refname:short)"');
    return output.split('\n').filter(Boolean).filter(b => b !== 'origin/HEAD');
  }

  async getDefaultBranch(): Promise<string | null> {
    try {
      const ref = await this.git('symbolic-ref refs/remotes/origin/HEAD');
      const match = ref.match(/^refs\/remotes\/origin\/(.+)$/);
      if (match) return `origin/${match[1]}`;
    } catch {}
    for (const candidate of ['main', 'master', 'develop']) {
      try {
        await this.git(`rev-parse --verify ${candidate}`);
        return candidate;
      } catch {}
    }
    return null;
  }

  async getCurrentBranch(): Promise<string> {
    return this.git('rev-parse --abbrev-ref HEAD');
  }

  async getCommits(branch: string, maxCount: number = 100): Promise<CommitInfo[]> {
    const base = await this.getDefaultBranch();
    const range = base ? `${base}..${branch}` : branch;
    const output = await this.git(
      `log ${range} --oneline --max-count=${maxCount} --format="%H|%h|%s|%an|%ai|%P" --first-parent`
    );
    return output.split('\n').filter(Boolean).map(line => {
      const [hash, shortHash, ...rest] = line.split('|');
      const parents = rest.pop() || '';
      const date = rest.pop() || '';
      const author = rest.pop() || '';
      const message = rest.join('|');
      return {
        hash, shortHash, message, author, date,
        isMerge: parents.split(' ').length >= 2,
      };
    });
  }

  async getCommitCount(branch: string): Promise<number> {
    const output = await this.git(`rev-list --count ${branch}`);
    return parseInt(output, 10);
  }

  async getBranchCommitCount(branch: string, mainBranch: string = 'main'): Promise<number> {
    try {
      const output = await this.git(`rev-list --count ${mainBranch}..${branch}`);
      return parseInt(output, 10) || 0;
    } catch {
      return 0;
    }
  }

  async getFilesInCommit(commitHash: string): Promise<FileChange[]> {
    const output = await this.git(
      `diff-tree --no-commit-id -r -c --name-status ${commitHash}`
    );
    return output.split('\n').filter(Boolean).map(line => {
      const [statusChar, ...fileParts] = line.split('\t');
      const file = fileParts.join('\t');
      let status: FileChange['status'];
      switch (statusChar) {
        case 'A': status = 'added'; break;
        case 'D': status = 'deleted'; break;
        case 'R': status = 'renamed'; break;
        default: status = 'modified'; break;
      }
      return { status, file };
    });
  }

  async getAllChangedFiles(commits: CommitInfo[]): Promise<FileChange[]> {
    if (commits.length === 0) return [];
    const seen = new Set<string>();
    const result: FileChange[] = [];

    for (const commit of commits) {
      const output = await this.git(
        `diff-tree --no-commit-id -r --name-status ${commit.hash}`
      );
      for (const line of output.split('\n').filter(Boolean)) {
        const [statusChar, ...fileParts] = line.split('\t');
        const file = fileParts.join('\t');
        if (seen.has(file)) continue;
        seen.add(file);
        let status: FileChange['status'];
        switch (statusChar) {
          case 'A': status = 'added'; break;
          case 'D': status = 'deleted'; break;
          case 'R': status = 'renamed'; break;
          default: status = 'modified'; break;
        }
        result.push({ status, file });
      }
    }

    return result;
  }

  async getFileContent(commitHash: string, filePath: string): Promise<string> {
    try {
      return await this.git(`show ${commitHash}:${filePath}`);
    } catch {
      return '';
    }
  }

  async getParentFileContent(commitHash: string, filePath: string): Promise<string> {
    try {
      return await this.git(`show ${commitHash}^:${filePath}`);
    } catch {
      return '';
    }
  }

  async getSquashedDiffContent(commits: CommitInfo[], filePath: string): Promise<{ oldContent: string; newContent: string }> {
    const firstCommit = commits[commits.length - 1];
    const lastCommit = commits[0];
    const oldContent = await this.getParentFileContent(firstCommit.hash, filePath);
    const newContent = await this.getFileContent(lastCommit.hash, filePath);
    return { oldContent, newContent };
  }

  async getFileDiffContent(commitHash: string, filePath: string): Promise<{ oldContent: string; newContent: string }> {
    const oldContent = await this.getParentFileContent(commitHash, filePath);
    const newContent = await this.getFileContent(commitHash, filePath);
    return { oldContent, newContent };
  }
}
