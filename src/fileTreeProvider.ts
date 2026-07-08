import * as vscode from 'vscode';
import { CommitInfo, FileChange, GitService } from './gitService';

export class SquashedNode extends vscode.TreeItem {
  constructor(commits: CommitInfo[], currentCommit: CommitInfo) {
    const first = commits[commits.length - 1];
    const last = commits[0];
    super(
      `Squashed (${commits.length} commits)`,
      vscode.TreeItemCollapsibleState.Collapsed
    );
    this.id = 'squashed';
    this.contextValue = 'squashed';
    this.iconPath = new vscode.ThemeIcon('git-merge');
    this.description = `${first.shortHash}..${last.shortHash}`;
    this.tooltip = `All changes from ${first.shortHash} to ${last.shortHash} (${commits.length} commits)`;
  }
}

export class FileNode extends vscode.TreeItem {
  public readonly commit: CommitInfo;
  public readonly commits: CommitInfo[];
  public readonly isSquashed: boolean;
  public readonly filePath: string;

  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    commit: CommitInfo,
    commits: CommitInfo[],
    fileChange?: FileChange,
    isSquashed: boolean = false,
    reviewed: boolean = false,
    reviewMode: boolean = false
  ) {
    super(label, collapsibleState);
    this.commit = commit;
    this.commits = commits;
    this.isSquashed = isSquashed;
    this.filePath = fileChange?.file || '';

    if (fileChange) {
      this.description = fileChange.status;
      this.contextValue = (reviewMode && !reviewed) ? 'fileUnreviewed' : 'fileReviewed';
      this.tooltip = `${fileChange.file} (${fileChange.status})`;
      this.command = {
        command: 'commitReview.openFileDiff',
        title: 'Open Diff',
        arguments: [fileChange, commit, commits, isSquashed]
      };
    }
  }

  static iconForStatus(status: string): vscode.ThemeIcon {
    switch (status) {
      case 'added': return new vscode.ThemeIcon('diff-added');
      case 'deleted': return new vscode.ThemeIcon('diff-removed');
      case 'renamed': return new vscode.ThemeIcon('diff-renamed');
      default: return new vscode.ThemeIcon('diff-modified');
    }
  }
}

export class InitReviewNode extends vscode.TreeItem {
  constructor(reviewMode: boolean) {
    super(
      reviewMode ? 'Stop Review' : 'Init Review',
      vscode.TreeItemCollapsibleState.None
    );
    this.id = 'init-review';
    this.contextValue = 'initReview';
    this.iconPath = reviewMode
      ? new vscode.ThemeIcon('check-all', new vscode.ThemeColor('testing.iconPassed'))
      : new vscode.ThemeIcon('eye');
    this.description = reviewMode ? 'review in progress' : 'track reviewed files';
    this.tooltip = reviewMode
      ? 'Click to stop reviewing'
      : 'Mark files as unreviewed, then track which you open';
    this.command = {
      command: 'commitReview.toggleReview',
      title: reviewMode ? 'Stop Review' : 'Init Review',
      arguments: [this]
    };
  }
}

export class FileTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private gitService: GitService;
  private currentCommit: CommitInfo | null = null;
  private commits: CommitInfo[] = [];
  private currentBranch: string = '';
  private squashedFiles: FileChange[] = [];
  private commitFiles: FileChange[] = [];
  private branchMode: boolean = false;
  private branchFiles: FileChange[] = [];
  private reviewMode: boolean = false;
  private reviewedFiles: Set<string> = new Set();

  constructor(gitService: GitService) {
    this.gitService = gitService;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getReviewMode(): boolean {
    return this.reviewMode;
  }

  markReviewed(filePath: string): void {
    if (this.reviewMode) {
      this.reviewedFiles.add(filePath);
      this.refresh();
    }
  }

  toggleReview(): void {
    this.reviewMode = !this.reviewMode;
    if (this.reviewMode) {
      this.reviewedFiles.clear();
    }
    this.refresh();
  }

  stopReview(): void {
    this.reviewMode = false;
    this.reviewedFiles.clear();
    this.refresh();
  }

  async loadCommitFiles(commit: CommitInfo, allCommits: CommitInfo[], branchName: string = ''): Promise<void> {
    this.branchMode = false;
    this.currentCommit = commit;
    this.commits = allCommits;
    this.currentBranch = branchName;
    this.reviewMode = false;
    this.reviewedFiles.clear();

    this.commitFiles = await this.gitService.getFilesInCommit(commit.hash);

    const commitIndex = allCommits.findIndex(c => c.hash === commit.hash);
    const rangeCommits = commitIndex >= 0 ? allCommits.slice(commitIndex) : [commit];
    this.squashedFiles = await this.gitService.getAllChangedFiles(rangeCommits);

    this.refresh();
  }

  async loadBranchFiles(branchName: string, allCommits: CommitInfo[]): Promise<void> {
    this.branchMode = true;
    this.currentBranch = branchName;
    this.commits = allCommits;
    this.currentCommit = allCommits[0] || null;
    this.reviewMode = false;
    this.reviewedFiles.clear();
    this.branchFiles = await this.gitService.getAllChangedFiles(allCommits);
    this.commitFiles = [];
    this.squashedFiles = [];
    this.refresh();
  }

  clear(): void {
    this.branchMode = false;
    this.currentCommit = null;
    this.commits = [];
    this.squashedFiles = [];
    this.commitFiles = [];
    this.branchFiles = [];
    this.reviewMode = false;
    this.reviewedFiles.clear();
    this.refresh();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): Thenable<vscode.TreeItem[]> {
    if (!this.currentCommit && !this.branchMode) {
      return Promise.resolve([this.getPlaceholder('Select a commit to review')]);
    }

    if (!element) {
      if (this.branchMode) {
        return Promise.resolve(this.getBranchRootItems());
      }
      return Promise.resolve(this.getRootItems());
    }

    if (element instanceof SquashedNode) {
      return Promise.resolve(this.getSquashedChildren());
    }

    return Promise.resolve([]);
  }

  private getPlaceholder(text: string): vscode.TreeItem {
    const item = new vscode.TreeItem(text, vscode.TreeItemCollapsibleState.None);
    item.description = '';
    return item;
  }

  private buildFileNodes(files: FileChange[], isSquashed: boolean): vscode.TreeItem[] {
    return files.map(fc => {
      const reviewed = this.reviewedFiles.has(fc.file);
      const label = this.reviewMode
        ? `${reviewed ? '○' : '⬤'} ${fc.file}`
        : fc.file;

      const node = new FileNode(
        label,
        vscode.TreeItemCollapsibleState.None,
        this.currentCommit!,
        this.commits,
        fc,
        isSquashed,
        reviewed,
        this.reviewMode
      );

      if (this.reviewMode) {
        node.iconPath = reviewed
          ? new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'))
          : new vscode.ThemeIcon('circle-large', new vscode.ThemeColor('testing.iconUnset'));
      } else {
        node.iconPath = FileNode.iconForStatus(fc.status);
      }

      node.command = {
        command: 'commitReview.openFileDiff',
        title: 'Open Diff',
        arguments: [fc, this.currentCommit!, this.commits, isSquashed]
      };

      return node;
    });
  }

  private getBranchRootItems(): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = [];

    const branchInfo = new vscode.TreeItem(
      this.currentBranch || 'Branch',
      vscode.TreeItemCollapsibleState.None
    );
    branchInfo.iconPath = new vscode.ThemeIcon('git-branch');
    branchInfo.description = 'All Changes';
    branchInfo.tooltip = `Branch: ${this.currentBranch} - all files changed`;
    items.push(branchInfo);

    items.push(new InitReviewNode(this.reviewMode));

    const separator = new vscode.TreeItem('', vscode.TreeItemCollapsibleState.None);
    separator.description = '───';
    items.push(separator);

    items.push(...this.buildFileNodes(this.branchFiles, true));

    return items;
  }

  private getRootItems(): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = [];

    const branchInfo = new vscode.TreeItem(
      this.currentBranch || 'Branch',
      vscode.TreeItemCollapsibleState.None
    );
    branchInfo.iconPath = new vscode.ThemeIcon('git-branch');
    branchInfo.description = `${this.commits.length} commits`;
    branchInfo.tooltip = `Branch: ${this.currentBranch}`;
    items.push(branchInfo);

    const commitInfo = new vscode.TreeItem(
      `${this.currentCommit!.shortHash} - ${this.currentCommit!.message.split('\n')[0]}`,
      vscode.TreeItemCollapsibleState.None
    );
    commitInfo.iconPath = new vscode.ThemeIcon('git-commit');
    commitInfo.description = this.currentCommit!.author;
    commitInfo.tooltip = this.currentCommit!.hash;
    items.push(commitInfo);

    items.push(new InitReviewNode(this.reviewMode));

    const separator = new vscode.TreeItem('', vscode.TreeItemCollapsibleState.None);
    separator.description = '───';
    items.push(separator);

    const squashed = new SquashedNode(
      this.commits.slice(this.commits.findIndex(c => c.hash === this.currentCommit!.hash)),
      this.currentCommit!
    );
    items.push(squashed);

    items.push(...this.buildFileNodes(this.commitFiles, false));

    return items;
  }

  private getSquashedChildren(): vscode.TreeItem[] {
    return this.buildFileNodes(this.squashedFiles, true);
  }
}
