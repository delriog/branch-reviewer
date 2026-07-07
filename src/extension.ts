import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import os from 'os';
import { GitService, BranchInfo, CommitInfo, FileChange } from './gitService';
import { CommitTreeProvider, CommitNode, BranchReviewNode } from './commitTreeProvider';
import { FileTreeProvider, InitReviewNode } from './fileTreeProvider';

export function activate(context: vscode.ExtensionContext) {
  const gitService = new GitService();
  const fileProvider = new FileTreeProvider(gitService);
  const commitProvider = new CommitTreeProvider(gitService, fileProvider);

  const branchTreeView = vscode.window.createTreeView('commitReview.commits', {
    treeDataProvider: commitProvider,
    showCollapseAll: true
  });

  const fileTreeView = vscode.window.createTreeView('commitReview.files', {
    treeDataProvider: fileProvider,
    showCollapseAll: false
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.selectCommit', (node: CommitNode) => {
      fileProvider.loadCommitFiles(
        node.commit,
        node.commits,
        node.branchName
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.reviewBranchChanges', async (node: BranchReviewNode) => {
      await fileProvider.loadBranchFiles(node.branchName, node.commits);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.openFileDiff', async (
      fileChange: FileChange,
      commit: CommitInfo,
      commits: CommitInfo[],
      isSquashed: boolean
    ) => {
      const tmpDir = path.join(os.tmpdir(), 'commit-review');
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }

      const ext = path.extname(fileChange.file);
      const safeFileName = fileChange.file.replace(/\//g, '_').replace(/\\/g, '_').replace(ext, '');
      let oldContent: string;
      let newContent: string;
      let label: string;

      if (isSquashed) {
        const commitIndex = commits.findIndex(c => c.hash === commit.hash);
        const rangeCommits = commitIndex >= 0 ? commits.slice(commitIndex) : [commit];
        const result = await gitService.getSquashedDiffContent(rangeCommits, fileChange.file);
        oldContent = result.oldContent;
        newContent = result.newContent;
        label = `squashed-${rangeCommits[0].shortHash}..${rangeCommits[rangeCommits.length - 1].shortHash}`;
      } else {
        const result = await gitService.getFileDiffContent(commit.hash, fileChange.file);
        oldContent = result.oldContent;
        newContent = result.newContent;
        label = commit.shortHash;
      }

      const oldFile = path.join(tmpDir, `${safeFileName}.old.${label}${ext}`);
      const newFile = path.join(tmpDir, `${safeFileName}.new.${label}${ext}`);

      fs.writeFileSync(oldFile, oldContent, 'utf-8');
      fs.writeFileSync(newFile, newContent, 'utf-8');

      const oldUri = vscode.Uri.file(oldFile);
      const newUri = vscode.Uri.file(newFile);
      const title = `${label}: ${path.basename(fileChange.file)}`;

      await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, title);

      fileProvider.markReviewed(fileChange.file);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.toggleReview', () => {
      fileProvider.toggleReview();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.refresh', async () => {
      await commitProvider.loadBranches();
    })
  );

  function formatBranchPick(b: BranchInfo) {
    const displayName = b.remote ? b.name.replace(/^origin\//, '') : b.name;
    return {
      label: `${b.current ? '✓ ' : ''}${displayName}${b.remote ? '' : ''}`,
      description: b.remote ? `origin • ${b.lastCommitDate}` : b.lastCommitDate,
      detail: b.remote ? `[remote] ${b.lastCommitMessage}` : b.lastCommitMessage,
      branch: b
    };
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.selectBranch', async () => {
      const branches = await gitService.getBranchesWithInfo();
      const items = branches.map(formatBranchPick);

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: 'Search or select a branch to review...',
        matchOnDescription: true,
        matchOnDetail: true,
      });

      if (selected) {
        await commitProvider.loadBranchAndCommits(selected.branch.name);
        fileProvider.clear();
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('commitReview.searchBranch', async () => {
      const query = await vscode.window.showInputBox({
        prompt: 'Filter branches by name (local and origin)',
        placeHolder: 'Type to filter branches in the tree...',
        value: commitProvider.getFilter(),
        ignoreFocusOut: true,
      });

      if (query === undefined) return;

      if (query === '') {
        commitProvider.loadBranches();
      } else {
        commitProvider.setFilter(query);
      }
    })
  );

  context.subscriptions.push(branchTreeView);
  context.subscriptions.push(fileTreeView);

  commitProvider.loadBranches();
}

export function deactivate() {}
